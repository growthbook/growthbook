import { ReactNode, useEffect, useState } from "react";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import { StylesConfig } from "react-select";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { Environment } from "shared/types/organization";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import MultiSelectField from "@/ui/MultiSelectField";
import OptionCheck from "@/components/Forms/OptionCheck";
import Tooltip from "@/ui/Tooltip";
import StatusDot from "@/components/Experiment/StatusDot";
import { ColorOption } from "@/components/Tags/TagsInput";
import styles from "./EnvironmentScopeField.module.scss";

const ALL = "__all_environments__";
const ALL_ON = "__all_on__";
const ALL_OFF = "__all_off__";
const ORG_DEFAULT = "__org_default__";
// Matches $wipe in EnvironmentScopeField.module.scss.
const WIPE_MS = 200;

// The feature's state in an environment, kept apart from the picker's checks.
const stateColor = (on: boolean) => (on ? "var(--green-9)" : "var(--gray-a8)");

const stateTip = (on: boolean) => (
  <>
    Environment is <strong>{on ? "on" : "off"}</strong>
  </>
);

// Focusable only outside the menu, where focus would close it.
function EnvironmentDot({
  on,
  tip,
  focusable = false,
}: {
  on: boolean;
  tip?: ReactNode;
  focusable?: boolean;
}) {
  const dot = (
    <StatusDot
      inline
      color={stateColor(on)}
      role="img"
      aria-label={on ? "On" : "Off"}
      tabIndex={focusable ? 0 : undefined}
    />
  );
  return tip ? <Tooltip content={tip}>{dot}</Tooltip> : dot;
}

// Rule-level environment scope editor. Sits under the Description field in
// every rule-type modal. `selectedEnvironments: []` with `allEnvironments: false`
// is a valid "pending" state (e.g. ramp seed).
export type EnvScopeProps = {
  environments: Environment[];
  allEnvironments: boolean;
  setAllEnvironments: (v: boolean) => void;
  selectedEnvironments: string[];
  // Only ever called right after setAllEnvironments(false).
  setSelectedEnvironments: (v: string[]) => void;
  // The feature's off environments. When given, each option shows its state.
  disabledEnvironmentIds?: string[];
  // Off for a form that enables the environments it uses, or that sets them.
  warnDisabled?: boolean;
  // Picking an environment turns it on, so every chip shows as on and bulk
  // actions beside the label take the place of "All Environments".
  pickTurnsOn?: boolean;
  // What "Use org defaults" picks.
  defaultEnvironmentIds?: string[];
  // Environments whose choice can't be changed here, and why.
  lockedEnvironmentIds?: string[];
  lockedMessage?: string;
  // Shown under an empty list; null when choosing none is fine.
  emptyWarning?: ReactNode;
  helpText?: ReactNode;
  label?: string;
  disabled?: boolean;
} & MarginProps;

export default function RuleEnvironmentScopeField({
  environments,
  allEnvironments,
  setAllEnvironments,
  selectedEnvironments,
  setSelectedEnvironments,
  disabledEnvironmentIds,
  warnDisabled = true,
  pickTurnsOn = false,
  defaultEnvironmentIds,
  lockedEnvironmentIds = [],
  lockedMessage,
  emptyWarning = "This rule will not apply in any environment until at least one is selected.",
  helpText,
  disabled = false,
  label = "Rule environments",
  ...marginProps
}: EnvScopeProps) {
  // "All" wipes in when picked and out when dropped; it stays in the value
  // until its wipe out ends.
  const [shownAll, setShownAll] = useState(allEnvironments);
  const [wipe, setWipe] = useState<"in" | "out" | null>(null);
  if (shownAll !== allEnvironments) {
    setShownAll(allEnvironments);
    setWipe(allEnvironments ? "in" : "out");
  }
  useEffect(() => {
    if (wipe !== "out") return;
    const timer = setTimeout(() => setWipe(null), WIPE_MS);
    return () => clearTimeout(timer);
  }, [wipe]);

  const lockedSet = new Set(lockedEnvironmentIds);
  const isOn = (id: string) =>
    selectedEnvironments.includes(id) ||
    (allEnvironments && !lockedSet.has(id));
  const envIds = environments.map((e) => e.id);
  const unlockedIds = envIds.filter((id) => !lockedSet.has(id));
  const isChecked = (value: string) =>
    value === ALL ? allEnvironments : isOn(value);

  const disabledIds = disabledEnvironmentIds ?? [];
  const disabledSet = new Set(disabledIds);
  const allEnvsDisabled =
    environments.length > 0 && disabledIds.length === environments.length;
  const affectedEnvIds = allEnvironments
    ? disabledIds
    : selectedEnvironments.filter((e) => disabledSet.has(e));
  const showPartialDisabledWarning =
    !allEnvsDisabled &&
    affectedEnvIds.length > 0 &&
    disabledIds.length < environments.length;

  // Centred on the note's first line.
  const offIcon = (
    <Flex align="center" height="var(--line-height-1)" pt="1px" aria-hidden>
      <EnvironmentDot on={false} />
    </Flex>
  );
  const disabledWarning = !warnDisabled ? null : allEnvsDisabled ? (
    <HelperText status="neutral" icon={offIcon} size="sm" mt="2">
      This Feature Flag is off in every environment, so this rule won&apos;t
      apply anywhere until an environment is enabled
    </HelperText>
  ) : showPartialDisabledWarning ? (
    <HelperText status="neutral" icon={offIcon} size="sm" mt="2">
      This Feature Flag is off in <strong>{affectedEnvIds.join(", ")}</strong>,
      so this rule won&apos;t apply there until{" "}
      {affectedEnvIds.length === 1
        ? "the environment is"
        : "the environments are"}{" "}
      enabled
    </HelperText>
  ) : null;

  const clear = () => {
    setAllEnvironments(false);
    setSelectedEnvironments([]);
  };
  // A menu row or chip toggles all it covers; unchecking one environment under
  // "All" keeps every other one.
  const toggle = (clicked: string) => {
    if (clicked === ALL_ON) return setAllEnvironments(true);
    if (clicked === ALL_OFF) return clear();
    if (clicked === ORG_DEFAULT) {
      setAllEnvironments(false);
      setSelectedEnvironments(defaultEnvironmentIds ?? []);
      return;
    }
    if (clicked === ALL) {
      if (allEnvironments) clear();
      else setAllEnvironments(true);
      return;
    }
    setAllEnvironments(false);
    setSelectedEnvironments(
      envIds.filter((id) => (id === clicked ? !isOn(id) : isOn(id))),
    );
  };

  const stateKnown = !!disabledEnvironmentIds;
  const chipState = stateKnown || pickTurnsOn;
  const chipOn = (id: string) => pickTurnsOn || !disabledSet.has(id);
  const envValue = (id: string) =>
    chipState ? (
      <Flex as="span" align="center" gap="1" className={styles.envChip}>
        <EnvironmentDot
          on={chipOn(id)}
          focusable
          tip={
            pickTurnsOn ? (
              <>
                Environment will start <strong>on</strong>
              </>
            ) : (
              stateTip(chipOn(id))
            )
          }
        />
        {id}
      </Flex>
    ) : (
      id
    );
  const envOption = (id: string) =>
    stateKnown ? (
      <Flex align="center" gap="1">
        <EnvironmentDot
          on={!disabledSet.has(id)}
          tip={stateTip(!disabledSet.has(id))}
        />
        {id}
      </Flex>
    ) : (
      id
    );
  // "All" lists each environment it covers as its own chip, so any one can be
  // removed; chips run in environment order, however they were picked.
  const showAllChip = !pickTurnsOn && (allEnvironments || wipe === "out");
  const value = [
    ...(showAllChip ? [ALL] : []),
    ...(allEnvironments
      ? envIds.filter(isOn)
      : [
          ...envIds.filter((id) => selectedEnvironments.includes(id)),
          ...selectedEnvironments.filter((id) => !envIds.includes(id)),
        ]),
  ];
  // Only the actions that would change something.
  const actions = [
    !unlockedIds.every(isOn) && { label: "Turn all on", value: ALL_ON },
    unlockedIds.some(isOn) && { label: "Turn all off", value: ALL_OFF },
    defaultEnvironmentIds &&
      unlockedIds.some(
        (id) => isOn(id) !== defaultEnvironmentIds.includes(id),
      ) && { label: "Use org defaults", value: ORG_DEFAULT },
  ].filter((a) => !!a);
  const chipStyles: StylesConfig<ColorOption, true> = {
    multiValue: (base, { data }) =>
      data.value === ALL
        ? {
            ...base,
            backgroundColor: "transparent",
            borderRadius: 0,
            borderRight: "1px solid var(--gray-a6)",
            paddingRight: 8,
            marginRight: 12,
          }
        : chipState
          ? {
              ...base,
              backgroundColor: "transparent",
              border: "0.5px solid var(--gray-a8)",
            }
          : {
              ...base,
              backgroundColor: "var(--form-multivalue-background-color)",
            },
  };

  const bulkActions =
    pickTurnsOn && actions.length && !disabled ? (
      <Flex gap="4" flexShrink="0">
        {actions.map((a) => (
          <Link key={a.value} size="sm" onClick={() => toggle(a.value)}>
            {a.label}
          </Link>
        ))}
      </Flex>
    ) : null;

  return (
    <Box {...marginProps}>
      {label || bulkActions ? (
        <Flex mb="2" justify="between" align="baseline" gap="3">
          <Text weight="semibold">{label}</Text>
          {bulkActions}
        </Flex>
      ) : null}
      <MultiSelectField
        legacyHeight
        aria-label={label || "Environments"}
        disabled={disabled}
        value={value}
        options={[
          ...(pickTurnsOn
            ? []
            : [
                {
                  label: "",
                  options: [{ label: "All Environments", value: ALL }],
                },
              ]),
          {
            label: "",
            options: environments.map((e) => ({
              label: e.id,
              value: e.id,
              tooltip: lockedSet.has(e.id) ? lockedMessage : undefined,
            })),
          },
        ]}
        hideSelectedOptions={false}
        isSearchable={false}
        isOptionChecked={isChecked}
        isOptionDisabled={(o) => "value" in o && lockedSet.has(o.value)}
        onChange={(next, action) => {
          if (action === "clear") return clear();
          const clicked =
            next.find((v) => !value.includes(v)) ??
            value.find((v) => !next.includes(v));
          if (clicked) toggle(clicked);
        }}
        customStyles={chipStyles}
        formatOptionLabel={(option, meta) => {
          if (meta.context !== "menu") {
            return option.value === ALL ? (
              <span
                className={clsx(
                  styles.allChip,
                  wipe === "in" && styles.wipeIn,
                  wipe === "out" && styles.wipeOut,
                )}
              >
                <Text weight="semibold" whiteSpace="nowrap">
                  {option.label}
                </Text>
              </span>
            ) : (
              envValue(option.value)
            );
          }
          const text =
            option.value === ALL ? option.label : envOption(option.value);
          return (
            <Flex align="center" gap="2" className={styles.option}>
              <OptionCheck
                checked={isChecked(option.value)}
                implied={
                  allEnvironments && !pickTurnsOn && option.value !== ALL
                }
              />
              {text}
            </Flex>
          );
        }}
        placeholder="No environments selected"
        sort={false}
        showCopyButton={false}
        containerClassName="w-full"
        helpText={helpText}
      />
      {!allEnvironments &&
        selectedEnvironments.length === 0 &&
        !disabledWarning &&
        emptyWarning && (
          <HelperText status="warning" size="sm" mt="2">
            {emptyWarning}
          </HelperText>
        )}
      {disabledWarning}
    </Box>
  );
}
