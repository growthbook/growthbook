import { ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import { FaCircleCheck, FaCircleXmark } from "react-icons/fa6";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { Environment } from "shared/types/organization";
import RadioGroup from "@/ui/RadioGroup";
import HelperText from "@/ui/HelperText";
import MultiSelectField from "@/ui/MultiSelectField";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import QuickEditButton, {
  editsOnClick,
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import { featureStatusColors } from "@/components/Features/featureStatusColors";

const MAX_PREVIEW_ENVIRONMENTS = 8;

// Read as a field does, at a field's height, until it opens for editing.
const FIELD_FRAME = {
  border: "1px solid var(--gray-a7)",
  borderRadius: "var(--radius-2)",
  background: "var(--color-surface)",
  minHeight: 36,
  padding: "2px 2px 2px 8px",
};

function EnvironmentPreview({ id, on }: { id: string; on: boolean }) {
  return (
    <Flex align="center" gap="1">
      {on ? (
        <FaCircleCheck size={14} style={{ color: featureStatusColors.on }} />
      ) : (
        <FaCircleXmark
          size={14}
          style={{ color: featureStatusColors.offMuted }}
        />
      )}
      <Text size="sm">{id}</Text>
    </Flex>
  );
}

// Rule-level environment scope editor. Sits under the Description field in
// every rule-type modal. `selectedEnvironments: []` with `allEnvironments: false`
// is a valid "pending" state (e.g. ramp seed).
export type EnvScopeProps = {
  environments: Environment[];
  allEnvironments: boolean;
  setAllEnvironments: (v: boolean) => void;
  selectedEnvironments: string[];
  setSelectedEnvironments: (v: string[]) => void;
  disabledEnvironmentIds?: string[];
  // Environments whose choice can't be changed here, and why.
  lockedEnvironmentIds?: string[];
  lockedMessage?: string;
  // Shown under an empty list; null when choosing none is fine.
  emptyWarning?: ReactNode;
  label?: string;
  disabled?: boolean;
  // Starts as a read-only row of the choice, which opens for editing.
  collapsible?: boolean;
} & MarginProps;

export default function RuleEnvironmentScopeField({
  environments,
  allEnvironments,
  setAllEnvironments,
  selectedEnvironments,
  setSelectedEnvironments,
  disabledEnvironmentIds = [],
  lockedEnvironmentIds = [],
  lockedMessage,
  emptyWarning = "This rule will not apply in any environment until at least one is selected.",
  disabled = false,
  label = "Rule environments",
  collapsible = false,
  ...marginProps
}: EnvScopeProps) {
  // An empty choice opens for editing, so its warning shows.
  const [collapsed, setCollapsed] = useState(
    collapsible && (allEnvironments || selectedEnvironments.length > 0),
  );
  const lockedSet = new Set(lockedEnvironmentIds);
  const isOn = (id: string) =>
    selectedEnvironments.includes(id) ||
    (allEnvironments && !lockedSet.has(id));
  const overflow = environments.slice(MAX_PREVIEW_ENVIRONMENTS);
  const options = environments.map((e) => ({
    label: e.id,
    value: e.id,
    tooltip: lockedSet.has(e.id) ? lockedMessage : undefined,
  }));

  const disabledSet = new Set(disabledEnvironmentIds);
  const allEnvsDisabled =
    environments.length > 0 &&
    disabledEnvironmentIds.length === environments.length;
  const affectedEnvIds = allEnvironments
    ? disabledEnvironmentIds
    : selectedEnvironments.filter((e) => disabledSet.has(e));
  const showPartialDisabledWarning =
    !allEnvsDisabled &&
    affectedEnvIds.length > 0 &&
    disabledEnvironmentIds.length < environments.length;

  const disabledWarning = allEnvsDisabled ? (
    <HelperText status="warning" size="sm" mt="2">
      This feature is not enabled in any environment. This rule will have no
      effect until at least one environment is enabled.
    </HelperText>
  ) : showPartialDisabledWarning ? (
    <HelperText status="warning" size="sm" mt="2">
      {affectedEnvIds.length === 1 ? (
        <>
          <strong>{affectedEnvIds[0]}</strong> is not enabled for this feature.
          This rule will have no effect there until the feature is enabled in
          that environment.
        </>
      ) : (
        <>
          <strong>{affectedEnvIds.join(", ")}</strong> are not enabled for this
          feature. This rule will have no effect there until the feature is
          enabled in those environments.
        </>
      )}
    </HelperText>
  ) : null;

  return (
    <Box {...marginProps}>
      {label ? (
        <Box mb={collapsed ? "1" : "3"}>
          <label className="mb-0" style={{ fontWeight: 600 }}>
            {label}
          </label>
        </Box>
      ) : null}
      {collapsed ? (
        <Flex
          align="center"
          gap="3"
          className={clsx(revealsQuickEdit, editsOnClick)}
          style={FIELD_FRAME}
        >
          <Flex gap="3" wrap="wrap" align="center" flexGrow="1">
            {environments.slice(0, MAX_PREVIEW_ENVIRONMENTS).map((e) => (
              <EnvironmentPreview key={e.id} id={e.id} on={isOn(e.id)} />
            ))}
            {overflow.length > 0 && (
              <Tooltip
                content={
                  <Flex direction="column" gap="1">
                    {overflow.map((e) => (
                      <EnvironmentPreview
                        key={e.id}
                        id={e.id}
                        on={isOn(e.id)}
                      />
                    ))}
                  </Flex>
                }
              >
                <span tabIndex={0}>
                  <Text color="text-low" size="sm">
                    +{overflow.length} more
                  </Text>
                </span>
              </Tooltip>
            )}
          </Flex>
          <QuickEditButton
            label="Edit environments"
            onClick={() => setCollapsed(false)}
            labelTooltip={false}
            fillsRow
          />
        </Flex>
      ) : (
        <>
          <RadioGroup
            value={allEnvironments ? "all" : "specific"}
            setValue={(v) => {
              setAllEnvironments(v === "all");
              // A list starts from the "all" it replaces, not from nothing.
              if (v === "specific" && !selectedEnvironments.length) {
                setSelectedEnvironments(environments.map((e) => e.id));
              }
            }}
            gap="0"
            disabled={disabled}
            options={[
              { value: "all", label: "All Environments" },
              { value: "specific", label: "Specific environments" },
            ]}
          />
          {allEnvironments && disabledWarning}
          {!allEnvironments && (
            <Box pl="5">
              <MultiSelectField
                legacyHeight
                disabled={disabled}
                value={selectedEnvironments}
                onChange={(vals) => setSelectedEnvironments(vals)}
                options={options}
                isOptionDisabled={(o) => "value" in o && lockedSet.has(o.value)}
                placeholder="No environments selected"
                sort={false}
                showCopyButton={false}
                containerClassName="w-full"
              />
              {selectedEnvironments.length === 0 &&
                !disabledWarning &&
                emptyWarning && (
                  <HelperText status="warning" size="sm" mt="2">
                    {emptyWarning}
                  </HelperText>
                )}
              {disabledWarning}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
