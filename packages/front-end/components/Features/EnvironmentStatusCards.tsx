import {
  Fragment,
  ReactNode,
  RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import { FeatureValueType } from "shared/types/feature";
import { PiArrowRight, PiCaretDown, PiCaretUp, PiMinus } from "react-icons/pi";
import {
  displayValue,
  holdoutException,
  reachedRules,
  EnvironmentStatus,
  EnvironmentValue,
  PrerequisiteResult,
  prerequisitesSummary,
  reasonCauses,
  servedDot,
  StepStatus,
  stepBucketing,
  stepServes,
  servesNull,
  stepTargets,
  TrafficStep,
} from "@/services/environmentStatus";
import { Popover } from "@/ui/Popover";
import ScrollArea from "@/ui/ScrollArea";
import Badge from "@/ui/Badge";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import Tooltip from "@/ui/Tooltip";
import { useIsOverflowingX } from "@/hooks/useIsOverflowing";
import useMediaQuery from "@/hooks/useMediaQuery";
import { PHONE_QUERY } from "@/components/Layout/constants";
import { PanelSlidingContext } from "@/components/CollapsiblePanelLayout";
import OverviewSection from "@/components/Features/OverviewSection";
import { QuickEdit } from "@/components/QuickEdit";
import ValueDisplay, { BooleanDot } from "./ValueDisplay";
import StateIcon from "./StateIcon";
import DraftChangesPopover, {
  DraftChangeMark,
  DraftChangeSection,
  mergeDraftChangeSections,
} from "./DraftChangesPopover";
import { featureStatusColors } from "./featureStatusColors";
import styles from "./EnvironmentStatusCards.module.scss";

// A prerequisite's state in each environment, with why on hover. Named, it's
// beside the environment's name; inline, it's sized to sit beside text.
type PrerequisiteStateRenderer = (
  prerequisiteId: string,
  environments: string[],
  options?: { named?: boolean; inline?: boolean },
) => ReactNode;

export type EnvironmentCard = {
  id: string;
  // Null until the prerequisites' states load.
  status: EnvironmentStatus | null;
  prerequisites: {
    id: string;
    index: number;
    result: PrerequisiteResult | null;
  }[];
  // What the draft changes about this environment's switch, if anything.
  environmentChanges: DraftChangeSection[] | null;
};

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 2,
});

function ValueText({
  value,
  valueType,
  muted = false,
  withPercent = true,
  revealable = false,
  brief = false,
}: {
  value: EnvironmentValue;
  valueType: FeatureValueType;
  muted?: boolean;
  // Off when the caller places the share itself.
  withPercent?: boolean;
  // Cut short, its whole value shows on hover or focus.
  revealable?: boolean;
  // In the fewest words, for a card's one line.
  brief?: boolean;
}) {
  if (value.kind === "none") {
    return (
      <Text color="text-low" whiteSpace="nowrap">
        Reaches no one
      </Text>
    );
  }
  if (value.kind === "varies") {
    return (
      <>
        {/* Some get true and some false. */}
        {valueType === "boolean" ? <BooleanDot fill="split" /> : null}
        <Text color="text-mid" fontStyle="italic" whiteSpace="nowrap">
          {brief ? "Varies" : "Varies by user"}
        </Text>
      </>
    );
  }
  const text = displayValue(value.value, valueType);
  const shown =
    valueType === "boolean" ? (
      <span
        className={styles.boolean}
        style={muted ? { opacity: 0.6 } : undefined}
      >
        {/* Serving nothing, a boolean flag reads as false. */}
        <ValueDisplay
          value={value.value ?? "false"}
          type="boolean"
          split={value.kind === "partial"}
        />
      </span>
    ) : text === null ? (
      // JSON with anything in it is named, never cut short.
      <Text color={muted ? "text-low" : "text-high"} whiteSpace="nowrap">
        JSON
      </Text>
    ) : (
      <ValueCode
        text={text}
        muted={muted || value.value === null}
        prose={valueType === "string" && value.value !== null}
        revealable={revealable}
      />
    );
  return (
    <>
      {shown}
      {withPercent ? <Percent value={value} brief={brief} /> : null}
    </>
  );
}

// A name cut short with its whole on hover; a link when it has somewhere to go.
function ClampedName({
  name,
  href,
  className = styles.fullWidth,
}: {
  name: string;
  href?: string;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const truncated = useIsOverflowingX(ref);
  return (
    <Tooltip content={name} enabled={truncated}>
      {href ? (
        <Link
          ref={ref as RefObject<HTMLAnchorElement>}
          href={href}
          className={className}
        >
          {name}
        </Link>
      ) : (
        <span ref={ref} className={className}>
          {name}
        </span>
      )}
    </Tooltip>
  );
}

function ValueCode({
  text,
  muted,
  prose = false,
  revealable = false,
}: {
  text: string;
  muted: boolean;
  // In the page's own font, which fits more of a string.
  prose?: boolean;
  revealable?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const truncated = useIsOverflowingX(ref, revealable, text);
  return (
    <Tooltip content={text} enabled={revealable && truncated}>
      <code
        ref={ref}
        className={clsx(styles.value, prose && styles.prose)}
        tabIndex={revealable && truncated ? 0 : undefined}
        style={{
          color: muted ? "var(--color-text-low)" : "var(--color-text-high)",
        }}
      >
        {text}
      </code>
    </Tooltip>
  );
}

// Attribute names, set apart from the words around them as code.
function Attributes({ names }: { names: string[] }) {
  return (
    <>
      {names.map((name, i) => (
        <Fragment key={name}>
          {i ? " or " : null}
          <ClampedName
            name={name}
            className={`${styles.attribute} ${styles.clamped}`}
          />
        </Fragment>
      ))}
    </>
  );
}

// The share a partial value reaches, when it's known.
function Percent({
  value,
  brief,
}: {
  value: EnvironmentValue;
  brief: boolean;
}) {
  if (value.kind !== "partial" || value.percent === null) return null;
  return (
    <Text color="text-mid" whiteSpace="nowrap">
      {brief ? null : "for "}
      {percentFormatter.format(value.percent)}
    </Text>
  );
}

function StepIcon({ status }: { status: StepStatus }) {
  switch (status) {
    case "on":
    case "met":
      return <StateIcon state="on" />;
    case "off":
      return <StateIcon state="off" />;
    case "unmet":
      return <StateIcon state="off" color={featureStatusColors.danger} />;
    case "varies":
      return <StateIcon state="varies" />;
    case "applies":
      return <PiArrowRight size={15} color="var(--color-text-high)" />;
    case "none":
    case "skipped":
      return <PiMinus size={15} color="var(--gray-8)" />;
  }
}

function Row({
  icon,
  label,
  muted = false,
  children = null,
}: {
  icon: ReactNode;
  label: ReactNode;
  muted?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <span className={styles.icon}>{icon}</span>
      {/* With nothing beside it, it takes the value's column too, rather than
          widening the labels'. */}
      <span
        className={
          children === null ? `${styles.label} ${styles.wide}` : styles.label
        }
      >
        <Text color={muted ? "text-low" : "text-high"} whiteSpace="nowrap">
          {label}
        </Text>
      </span>
      {children === null ? null : (
        <Flex
          align="center"
          gap="2"
          minWidth="0"
          pl="3"
          style={{ minHeight: 28 }}
        >
          {children}
        </Flex>
      )}
    </div>
  );
}

// A group of rows, under what they come to together.
function Section({
  label,
  icon,
  muted = false,
}: {
  label: string;
  icon: ReactNode;
  muted?: boolean;
}) {
  return (
    <div className={styles.section}>
      <span className={styles.icon}>{icon}</span>
      <Text weight="medium" color={muted ? "text-low" : "text-mid"}>
        {label}
      </Text>
    </div>
  );
}

// Labeled lines beside a row's label: what it serves, and to whom.
function Fields({
  fields,
  labelColor = "text-low",
}: {
  fields: { label: string; value: ReactNode }[];
  labelColor?: "text-low" | "text-mid";
}) {
  return (
    <span className={`${styles.fields} ${styles.stepFields}`}>
      {fields.map(({ label, value }) => (
        <Fragment key={label}>
          <Text color={labelColor} whiteSpace="nowrap">
            {label}:
          </Text>
          <span className={styles.line}>{value}</span>
        </Fragment>
      ))}
    </span>
  );
}

// What a rule or rules serve whoever they reach, and who that is.
function StepFields({
  step,
  valueType,
}: {
  step: TrafficStep;
  valueType: FeatureValueType;
}) {
  const serves = stepServes(step, valueType === "boolean");
  const targets = stepTargets(step);
  const bucketing = stepBucketing(step);
  return (
    <Fields
      fields={[
        ...(serves
          ? [
              {
                label: "Serves",
                // Split across an experiment's arms, its values say less than
                // how many there are.
                value:
                  serves.kind === "varies" &&
                  valueType !== "boolean" &&
                  step.variations ? (
                    <Text color="text-mid">{step.variations} variations</Text>
                  ) : (
                    <ValueText
                      value={serves}
                      valueType={valueType}
                      revealable
                    />
                  ),
              },
            ]
          : []),
        ...(targets
          ? [
              {
                label: "Targets",
                value: <Text color="text-mid">{targets}</Text>,
              },
            ]
          : []),
        ...(bucketing
          ? [
              {
                label: bucketing.label,
                value: (
                  <Text color="text-mid">
                    <Attributes names={[bucketing.attribute]} />
                  </Text>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}

function Drilldown({
  card,
  status,
  valueType,
  prerequisiteState,
}: {
  card: EnvironmentCard;
  status: EnvironmentStatus;
  valueType: FeatureValueType;
  prerequisiteState: PrerequisiteStateRenderer;
}) {
  const holdout = status.steps.find(({ step }) => step.kind === "holdout");
  const reached = reachedRules(status);
  const prerequisitesMuted = status.prerequisites === "skipped";
  return (
    <div className={styles.rows}>
      <Row icon={<StepIcon status={status.environment} />} label="Environment">
        {/* Archived, it isn't sent at all, whatever its switch says. */}
        <Text color="text-mid" whiteSpace="nowrap">
          {status.reason.kind === "archived"
            ? "Archived, not sent to SDKs"
            : status.environment === "on"
              ? "On"
              : "Off"}
        </Text>
      </Row>
      {/* Ahead of the prerequisites, as the SDK evaluates it. */}
      {status.holdout !== "none" ? (
        <Row
          icon={<StepIcon status={holdout ? "applies" : "skipped"} />}
          muted={!holdout}
          label="Holdout"
        >
          {holdout ? (
            <StepFields step={holdout.step} valueType={valueType} />
          ) : (
            <Text color="text-low">Not reachable</Text>
          )}
        </Row>
      ) : null}
      {card.prerequisites.length ? (
        <>
          <Section
            label="Prerequisites"
            icon={<StepIcon status={status.prerequisites} />}
            muted={prerequisitesMuted}
          />
          <div className={styles.group}>
            {card.prerequisites.map((p) => (
              <Row
                key={p.index}
                icon={null}
                muted={prerequisitesMuted}
                label={<ClampedName name={p.id} className={styles.clamped} />}
              >
                <Flex align="start" gap="2" minWidth="0" py="1">
                  {prerequisitesMuted ? null : (
                    <Flex align="center" height="20px">
                      {prerequisiteState(p.id, [card.id], { inline: true })}
                    </Flex>
                  )}
                  <Text color={prerequisitesMuted ? "text-low" : "text-mid"}>
                    <span className={styles.summaryText}>
                      {prerequisitesSummary([p.result], status.prerequisites)}
                    </span>
                  </Text>
                </Flex>
              </Row>
            ))}
          </div>
        </>
      ) : null}
      {reached.count ? (
        reached.rule ? (
          <Row
            icon={<StepIcon status="applies" />}
            // Named as a rule: "Experiment rule", "Force rule".
            label={
              /rule$/i.test(reached.rule.label)
                ? reached.rule.label
                : `${reached.rule.label} rule`
            }
          >
            <StepFields step={reached.rule} valueType={valueType} />
          </Row>
        ) : (
          <Row
            icon={<StepIcon status="applies" />}
            label={`${reached.count} ${reached.count === 1 ? "rule" : "rules"} reached`}
          />
        )
      ) : (
        <Row icon={<StepIcon status="skipped" />} muted label="Rules">
          {/* Rules that reach no one aren't listed, but they're there. */}
          <Text color="text-low">
            {status.rules === "skipped"
              ? "Not reachable"
              : status.rules === "none"
                ? "None"
                : "None reach anyone"}
          </Text>
        </Row>
      )}
      <Row
        icon={<StepIcon status={status.defaultValue} />}
        muted={status.defaultValue === "skipped"}
        label="Default value"
      >
        {status.defaultValue === "skipped" ? (
          <Text color="text-low">Not reachable</Text>
        ) : (
          <Fields
            fields={[
              {
                label: "Serves",
                value: (
                  <ValueText
                    value={{ kind: "value", value: status.servedDefault }}
                    valueType={valueType}
                    revealable
                  />
                ),
              },
              // Only whoever a step ahead of it skips.
              ...(status.defaultWithout.length
                ? [
                    {
                      label: "Targets",
                      value: (
                        <Text color="text-mid">
                          Users without{" "}
                          <Attributes names={status.defaultWithout} />
                        </Text>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Row>
    </div>
  );
}

function ExceptionMark() {
  return (
    <span className={styles.exceptionMark}>
      <Text color="text-mid">
        <span aria-hidden>*</span>
        <VisuallyHidden>, except for users in the holdout</VisuallyHidden>
      </Text>
    </span>
  );
}

function Result({
  status,
  valueType,
}: {
  status: EnvironmentStatus;
  valueType: FeatureValueType;
}) {
  const { value } = status;
  const exception = holdoutException(status, valueType === "boolean");
  return (
    <div className={styles.result}>
      <Fields
        labelColor="text-mid"
        fields={[
          {
            label: "Evaluates to",
            value: (
              <>
                {valueType === "boolean" ? null : (
                  <BooleanDot fill={servedDot(status, valueType)} />
                )}
                {valueType !== "boolean" &&
                value.kind === "value" &&
                value.value === null ? (
                  <ValueCode text="null" muted={false} />
                ) : (
                  <ValueText value={value} valueType={valueType} revealable />
                )}
                {exception ? <ExceptionMark /> : null}
              </>
            ),
          },
          {
            label: "Reason",
            value: (
              <Text color="text-mid" whiteSpace="normal">
                {reasonCauses(status.reason).map((cause, i) =>
                  i ? (
                    <Fragment key={i}>
                      {" "}
                      <span className={styles.cause}>+ {cause}</span>
                    </Fragment>
                  ) : (
                    cause
                  ),
                )}
                {/* isOn() reads null as false, but getFeatureValue() returns
                    the caller's fallback. */}
                {valueType === "boolean" && servesNull(status) ? (
                  <>
                    , so the SDK gets <ValueCode text="null" muted={false} />
                  </>
                ) : null}
              </Text>
            ),
          },
        ]}
      />
      {exception ? (
        <div className={styles.exception}>
          <Text size="sm" color="text-mid" whiteSpace="normal">
            * Except {exception.users}, who get
          </Text>
          {displayValue(exception.value, valueType) === null ? (
            <Text size="sm" color="text-mid">
              the holdout&apos;s JSON
            </Text>
          ) : (
            <ValueText
              value={{ kind: "value", value: exception.value }}
              valueType={valueType}
              revealable
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

function Card({
  card,
  valueType,
  toggle,
  prerequisiteState,
  listed = false,
  besideList = false,
}: {
  card: EnvironmentCard;
  valueType: FeatureValueType;
  toggle: ReactNode;
  prerequisiteState: PrerequisiteStateRenderer;
  // A row of the More list, rather than a card of its own.
  listed?: boolean;
  // Its breakdown opens beside the list, where there's room.
  besideList?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const { status } = card;
  const Caret = open ? PiCaretUp : PiCaretDown;
  return (
    <div className={listed ? styles.listed : styles.card}>
      <span className={styles.toggle}>{toggle}</span>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side={besideList && !isPhone ? "left" : "bottom"}
        align="start"
        sideOffset={5}
        showArrow={false}
        trigger={
          <button type="button" className={styles.trigger}>
            <span className={styles.summary}>
              <span className={styles.name}>
                {card.environmentChanges ? (
                  <Text weight="semibold" color="text-mid" truncate>
                    <DraftChangesPopover sections={card.environmentChanges}>
                      <span className={styles.changed}>{card.id}</span>
                    </DraftChangesPopover>
                  </Text>
                ) : (
                  <Text weight="semibold" color="text-mid">
                    <ClampedName name={card.id} className={styles.fullWidth} />
                  </Text>
                )}
              </span>
              <CardValue status={status} valueType={valueType} />
              <Caret size={14} color="var(--gray-9)" className={styles.caret} />
            </span>
          </button>
        }
        aria-label={card.id}
        content={
          <>
            <div className={styles.title}>
              <Heading as="h4" size="xs" overflowWrap="anywhere">
                {card.id}
              </Heading>
            </div>
            {status ? (
              <>
                <Result status={status} valueType={valueType} />
                <Drilldown
                  card={card}
                  status={status}
                  valueType={valueType}
                  prerequisiteState={prerequisiteState}
                />
              </>
            ) : (
              <Text color="text-low">What it serves isn&apos;t known yet.</Text>
            )}
          </>
        }
      />
    </div>
  );
}

// Off, an environment serves nothing, which its switch already says.
function CardValue({
  status,
  valueType,
}: {
  status: EnvironmentStatus | null;
  valueType: FeatureValueType;
}) {
  if (!status) return <Text color="text-low">…</Text>;
  if (status.reason.kind === "disabled") return null;
  const isBoolean = valueType === "boolean";
  // Beside its share, a cut-short value reads as what everyone gets.
  const value: EnvironmentValue =
    status.value.kind === "partial" && !isBoolean
      ? { kind: "varies" }
      : status.value;
  return (
    <span className={styles.served}>
      {isBoolean ? null : <BooleanDot fill={servedDot(status, valueType)} />}
      <ValueText value={value} valueType={valueType} brief />
      {holdoutException(status, isBoolean) ? <ExceptionMark /> : null}
    </span>
  );
}

function MoreCards({
  cards,
  valueType,
  renderToggle,
  prerequisiteState,
  stacked,
}: {
  cards: EnvironmentCard[];
  valueType: FeatureValueType;
  renderToggle: (environment: string) => ReactNode;
  prerequisiteState: PrerequisiteStateRenderer;
  stacked: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Several environments' switches read as one section of them.
  const changes = mergeDraftChangeSections(
    cards.flatMap((card) => card.environmentChanges ?? []),
  ).map((section) =>
    section.title === "Environment" && section.rows.length > 1
      ? { ...section, title: "Environments" }
      : section,
  );
  const Caret = open ? PiCaretUp : PiCaretDown;
  return (
    <div className={styles.card}>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="bottom"
        align="end"
        sideOffset={5}
        showArrow={false}
        aria-label="More environments"
        trigger={
          <button type="button" className={styles.trigger}>
            <span className={clsx(styles.summary, !stacked && styles.compact)}>
              <Flex as="span" align="center" gap="1">
                <Text weight="semibold" color="text-mid" whiteSpace="nowrap">
                  {changes.length ? (
                    <DraftChangesPopover sections={changes}>
                      <span className={styles.changed}>More</span>
                    </DraftChangesPopover>
                  ) : (
                    "More"
                  )}
                </Text>
                <Badge
                  label={String(cards.length)}
                  size="xs"
                  color="gray"
                  variant="soft"
                  radius="full"
                />
              </Flex>
              {stacked ? (
                <span className={styles.name}>
                  <Text size="sm" color="text-low" truncate>
                    {cards.map((card) => card.id).join(", ")}
                  </Text>
                </span>
              ) : null}
              <Caret size={14} color="var(--gray-9)" className={styles.caret} />
            </span>
          </button>
        }
        // The rows run edge to edge, and so does the scrollbar.
        contentStyle={{ padding: 0, overflow: "hidden" }}
        content={
          <ScrollArea style={{ maxHeight: "60vh" }}>
            <div className={styles.moreList}>
              {cards.map((card) => (
                <Card
                  key={card.id}
                  card={card}
                  valueType={valueType}
                  toggle={renderToggle(card.id)}
                  prerequisiteState={prerequisiteState}
                  listed
                  besideList={!stacked}
                />
              ))}
            </div>
          </ScrollArea>
        }
      />
    </div>
  );
}

const CARD_MIN_WIDTH = 248;
const CARD_MAX_WIDTH = 350;
const MORE_WIDTH = 96;
const STACKED_SLOTS = 4;

export default function EnvironmentStatusCards({
  cards,
  valueType,
  renderToggle,
  prerequisiteState,
}: {
  cards: EnvironmentCard[];
  valueType: FeatureValueType;
  renderToggle: (environment: string) => ReactNode;
  prerequisiteState: PrerequisiteStateRenderer;
}) {
  const sliding = useContext(PanelSlidingContext);
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(1);
  const [fitsBesideMore, setFitsBesideMore] = useState(1);
  useLayoutEffect(() => {
    const grid = ref.current;
    // Held while the details panel slides, so cards don't regroup each frame.
    if (!grid || sliding) return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(grid).columnGap);
      setFits(
        Math.max(
          1,
          Math.floor((grid.clientWidth + gap) / (CARD_MIN_WIDTH + gap)),
        ),
      );
      setFitsBesideMore(
        Math.floor((grid.clientWidth - MORE_WIDTH) / (CARD_MIN_WIDTH + gap)),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [sliding]);
  // One row or a full stack, never a part-filled second row.
  const stacked = fits < 3 && cards.length > fits;
  const hasMore = cards.length > (stacked ? STACKED_SLOTS : fits);
  const shown = !hasMore
    ? cards.length
    : stacked
      ? STACKED_SLOTS - 1
      : fitsBesideMore;
  return (
    <div
      ref={ref}
      className={styles.grid}
      style={{
        gridTemplateColumns: stacked
          ? "minmax(0, 1fr)"
          : `repeat(${shown}, minmax(0, ${CARD_MAX_WIDTH}px))${hasMore ? " max-content" : ""}`,
      }}
    >
      {cards.slice(0, shown).map((card) => (
        <Card
          key={card.id}
          card={card}
          valueType={valueType}
          toggle={renderToggle(card.id)}
          prerequisiteState={prerequisiteState}
        />
      ))}
      {hasMore ? (
        <MoreCards
          cards={cards.slice(shown)}
          valueType={valueType}
          renderToggle={renderToggle}
          prerequisiteState={prerequisiteState}
          stacked={stacked}
        />
      ) : null}
    </div>
  );
}

export function PrerequisiteList({
  prerequisites,
  removed,
  changes,
  environments,
  prerequisiteState,
  edit,
  children,
}: {
  prerequisites: {
    id: string;
    index: number;
    change: "added" | "edited" | null;
  }[];
  // Live prerequisites the viewed draft removes.
  removed: string[];
  // What the draft changes about them, if anything.
  changes: DraftChangeSection[] | null;
  environments: string[];
  prerequisiteState: PrerequisiteStateRenderer;
  edit: QuickEdit | null;
  // Follows the list.
  children?: ReactNode;
}) {
  return (
    <OverviewSection
      title={
        changes ? (
          <DraftChangesPopover sections={changes}>
            <span className={styles.changed}>Prerequisites</span>
          </DraftChangesPopover>
        ) : (
          "Prerequisites"
        )
      }
      edit={edit}
    >
      <div className={styles.prerequisites}>
        {prerequisites.map((p) => (
          <div key={p.index} className={styles.prerequisite}>
            <Flex align="center" gap="2" minWidth="0">
              <ClampedName name={p.id} href={`/features/${p.id}`} />
              {p.change ? <DraftChangeMark change={p.change} spelled /> : null}
            </Flex>
            <Flex wrap="wrap" gapX="5" gapY="1" minWidth="0">
              {prerequisiteState(p.id, environments, { named: true })}
            </Flex>
          </div>
        ))}
        {removed.map((id) => (
          <div key={id} className={styles.prerequisite}>
            <Flex align="center" gap="2" minWidth="0">
              <TruncatedText text={id} color="text-low" />
              <DraftChangeMark change="removed" spelled />
            </Flex>
          </div>
        ))}
      </div>
      {children}
    </OverviewSection>
  );
}
