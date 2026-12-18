import { useFormContext } from "react-hook-form";
import { MAX_DESCRIPTION_LENGTH } from "shared/constants";
import { FeatureInterface, FeatureRule } from "shared/types/feature";
import { Box, TextField, Text, Flex, Grid } from "@radix-ui/themes";
import {
  PiCaretUpFill,
  PiCaretDownFill,
  PiLockBold,
  PiLockOpenBold,
} from "react-icons/pi";
import { useCallback, useState } from "react";
import FeatureValueField from "@/components/Features/FeatureValueField";
import SelectField from "@/components/Forms/SelectField";
import { FIVE_LINES_HEIGHT } from "@/components/Forms/CodeTextArea";
import {
  NewExperimentRefRule,
  useAttributeSchema,
  resolveAttributeFilter,
} from "@/services/features";
import TargetingFieldsGroup from "@/components/Features/TargetingFieldsGroup";
import { type RuleCyclicResult } from "@/components/Features/PrerequisiteInput";
import { useDefinitions } from "@/services/DefinitionsContext";
import MetricsSelector from "@/components/Experiment/MetricsSelector";
import Checkbox from "@/ui/Checkbox";
import useOrgSettings from "@/hooks/useOrgSettings";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/components/Tooltip/Tooltip";
import AssignmentQueryFields, {
  useAssignmentQuerySelection,
} from "@/components/Experiment/AssignmentQueryFields";
import ScheduleInputs from "@/components/Features/LegacyScheduleInputs";
import {
  formatAttributeOptionLabel,
  toAttributeOption,
} from "@/components/Features/AttributeOptionTooltip";
import RuleEnvironmentScopeField, {
  type EnvScopeProps,
} from "@/components/Features/RuleModal/EnvironmentScopeField";
import RuleProjectScopeField, {
  type ProjectScopeProps,
} from "@/components/Features/RuleModal/ProjectScopeField";
import Callout from "@/ui/Callout";
import type { SafeRolloutRuleCreateFields } from "@/components/Features/RuleModal";
import type { SavedAssignmentSelection } from "@/services/datasources";

export default function SafeRolloutFields({
  feature,
  attributeProjects,
  savedGroupProjects,
  attributeSelectIndicator,
  environment,
  setPrerequisiteTargetingSdkIssues,
  isCyclic,
  cyclicFeatureId,
  conditionKey,
  mode,
  isDraft,
  defaultValues,
  setScheduleToggleEnabled,
  scheduleToggleEnabled,
  envScope,
  projectScope,
  onRuleCyclicChange,
}: {
  feature: FeatureInterface;
  attributeProjects?: string[] | null;
  savedGroupProjects?: string[] | null;
  attributeSelectIndicator?: React.ReactNode;
  environment: string;
  defaultValues: FeatureRule | NewExperimentRefRule;
  setPrerequisiteTargetingSdkIssues: (b: boolean) => void;
  isCyclic: boolean;
  cyclicFeatureId: string | null;
  conditionKey: number;
  scheduleToggleEnabled: boolean;
  setScheduleToggleEnabled: (b: boolean) => void;
  mode: "create" | "edit" | "duplicate";
  isDraft: boolean;
  envScope: EnvScopeProps;
  projectScope: ProjectScopeProps;
  onRuleCyclicChange?: (result: RuleCyclicResult) => void;
}) {
  const form = useFormContext();
  const [advancedOptionsOpen, setAdvancedOptionsOpen] = useState(false);
  const [advancedOptionsSeedOpen, setAdvancedOptionsSeedOpen] = useState(false);
  const attributeSchema = useAttributeSchema(
    false,
    resolveAttributeFilter(attributeProjects, feature.project),
  );
  const hasHashAttributes =
    attributeSchema.filter((x) => x.hashAttribute).length > 0;
  const { datasources } = useDefinitions();
  const [controlValueDisabled, setControlValueDisabled] = useState(true);

  const disableFields = !isDraft && mode !== "create";
  const dataSourceOptions =
    datasources?.map((ds) => ({
      label: ds.name,
      value: ds.id,
    })) || [];
  const dataSource = datasources?.find(
    (ds) => ds.id === form.watch("safeRolloutFields.datasourceId"),
  );
  const settings = useOrgSettings();
  const { setValue } = form;
  const setExposureQueryId = useCallback(
    (value: string) => setValue("safeRolloutFields.exposureQueryId", value),
    [setValue],
  );
  const setExposureQueryIdentifierType = useCallback(
    (value: string | undefined) =>
      setValue("safeRolloutFields.exposureQueryIdentifierType", value),
    [setValue],
  );
  // The selection the rule was saved with; `defaultValues` is rebuilt from the
  // latest page data on every render.
  const [savedSelection] = useState<SavedAssignmentSelection>(() => {
    const saved = (defaultValues as Partial<SafeRolloutRuleCreateFields>)
      .safeRolloutFields;
    return {
      datasource: saved?.datasourceId,
      exposureQueryId: saved?.exposureQueryId,
    };
  });
  const assignmentQuerySelection = useAssignmentQuerySelection({
    datasource: dataSource,
    project: feature.project,
    hashAttribute: form.watch("hashAttribute"),
    exposureQueryId: form.watch("safeRolloutFields.exposureQueryId"),
    identifierType: form.watch("safeRolloutFields.exposureQueryIdentifierType"),
    setExposureQueryId,
    setIdentifierType: setExposureQueryIdentifierType,
    autoRepair: mode !== "edit" && !!dataSource?.properties?.exposureQueries,
    savedSelection: mode === "edit" ? savedSelection : null,
  });

  const durationValue = form.watch("safeRolloutFields.maxDuration.amount");
  const unit = form.watch("safeRolloutFields.maxDuration.unit") || "days";
  const unitMultipliers = {
    days: 24 * 60 * 60 * 1000,
    hours: 60 * 60 * 1000,
    minutes: 60 * 1000,
  };

  const dateMonitoredUntil = durationValue
    ? new Date(
        new Date().getTime() + durationValue * (unitMultipliers[unit] || 0),
      )
    : null;

  const renderTargeting = () => {
    return (
      <>
        <TargetingFieldsGroup
          project={feature.project || ""}
          attributeProjects={attributeProjects}
          savedGroupProjects={savedGroupProjects}
          environments={[environment]}
          feature={feature}
          savedGroups={form.watch("savedGroups") || []}
          setSavedGroups={(savedGroups) =>
            form.setValue("savedGroups", savedGroups)
          }
          condition={form.watch("condition") || ""}
          setCondition={(value) => form.setValue("condition", value)}
          conditionKey={conditionKey}
          prerequisites={form.watch("prerequisites") || []}
          setPrerequisites={(prerequisites) =>
            form.setValue("prerequisites", prerequisites)
          }
          setPrerequisiteTargetingSdkIssues={setPrerequisiteTargetingSdkIssues}
          onRuleCyclicChange={onRuleCyclicChange}
        />
        {isCyclic && (
          <Callout status="error">
            A prerequisite (<code>{cyclicFeatureId}</code>) creates a circular
            dependency. Remove this prerequisite to continue.
          </Callout>
        )}

        {mode === "duplicate" && !!form.watch("seed") && (
          <div
            className="ml-auto link-purple cursor-pointer mb-2"
            onClick={(e) => {
              e.preventDefault();
              setAdvancedOptionsOpen(!advancedOptionsOpen);
            }}
          >
            {!advancedOptionsOpen ? (
              <PiCaretDownFill className="mr-1" />
            ) : (
              <PiCaretUpFill className="mr-1" />
            )}
            Advanced Options
          </div>
        )}
        {mode === "duplicate" &&
          !!form.watch("seed") &&
          advancedOptionsOpen && (
            <div className="ml-2">
              <Checkbox
                value={form.watch("sameSeed")}
                setValue={(value: boolean) => form.setValue("sameSeed", value)}
                label="Same seed"
              />
            </div>
          )}
      </>
    );
  };

  const renderDataAndMetrics = () => {
    return (
      <>
        <SelectField
          size="legacy"
          withRadixThemedPortal
          disabled={disableFields}
          label="Sample based on attribute"
          extraIndicator={attributeSelectIndicator}
          options={attributeSchema
            .filter((s) => !hasHashAttributes || s.hashAttribute)
            .map(toAttributeOption)}
          value={form.watch("hashAttribute")}
          onChange={(v) => {
            form.setValue("hashAttribute", v);
          }}
          formatOptionLabel={formatAttributeOptionLabel}
          className="mb-2"
          required
        />
        <div className="mb-4">
          <span
            className="ml-auto link-purple cursor-pointer"
            onClick={(e) => {
              e.preventDefault();
              setAdvancedOptionsSeedOpen(!advancedOptionsSeedOpen);
            }}
          >
            {!advancedOptionsSeedOpen ? (
              <PiCaretDownFill className="mr-1" />
            ) : (
              <PiCaretUpFill className="mr-1" />
            )}
            Advanced Options
          </span>
          {advancedOptionsSeedOpen && (
            <div className="mt-3 mb-5">
              <Text as="label" weight="medium" size="2" mb="2">
                Seed
              </Text>
              <TextField.Root
                {...form.register("seed")}
                disabled={disableFields}
              />
            </div>
          )}
        </div>

        <div className="bg-highlight rounded p-3 mb-4">
          <div className="mb-3 pb-1">
            <SelectField
              size="legacy"
              label="Data source"
              className="portal-overflow-ellipsis"
              options={datasources.map((d) => {
                const isDefaultDataSource = d.id === settings.defaultDataSource;
                return {
                  value: d.id,
                  label: `${d.name}${
                    d.description ? ` — ${d.description}` : ""
                  }${isDefaultDataSource ? " (default)" : ""}`,
                };
              })}
              value={form.watch("safeRolloutFields.datasourceId")}
              onChange={(v) =>
                form.setValue("safeRolloutFields.datasourceId", v)
              }
              required
              placeholder="Select a data source"
              // Add a disabled state while loading
              disabled={!dataSourceOptions || disableFields}
            />
            {dataSourceOptions.length === 0 && (
              <Callout status="warning" mt="2">
                <small>
                  No data sources configured. Please add a data source in the
                  settings.
                </small>
              </Callout>
            )}
          </div>
          <div className="pb-1">
            <AssignmentQueryFields
              selection={assignmentQuerySelection}
              size="legacy"
              disabled={
                disableFields || !form.watch("safeRolloutFields.datasourceId")
              }
            />
          </div>
          <div className="pb-1 ">
            <Text as="label" size="2" weight="medium">
              Guardrail metrics
              <Text size="1" as="div" weight="regular" color="gray">
                Metrics to monitor during safe rollout
              </Text>
            </Text>

            {/* TODO validate at least one metric is selected */}
            <MetricsSelector
              datasource={form.watch("safeRolloutFields.datasourceId")}
              exposureQueryId={form.watch("safeRolloutFields.exposureQueryId")}
              exposureQueryIdentifierType={form.watch(
                "safeRolloutFields.exposureQueryIdentifierType",
              )}
              project={feature.project}
              includeFacts={true}
              forceSingleMetric={false}
              includeGroups={true}
              selected={
                form.watch("safeRolloutFields.guardrailMetricIds") || []
              }
              disabled={!form.watch("safeRolloutFields.exposureQueryId")}
              onChange={(v) =>
                form.setValue("safeRolloutFields.guardrailMetricIds", v)
              }
            />
          </div>
          <div className="pb-1">
            <Text as="label" size="2" weight="medium">
              Duration to monitor guardrail results
              <Text size="1" as="div" weight="regular" color="gray">
                Enter the number of days to monitor for regressions and receive
                recommendations based on guardrail metric results
              </Text>
            </Text>
            <Box maxWidth="100px">
              <TextField.Root
                placeholder=""
                type="number"
                disabled={
                  form.watch("status") === "stopped" ||
                  form.watch("status") === "rolled-back" ||
                  form.watch("status") === "released"
                }
                required
                {...form.register("safeRolloutFields.maxDuration.amount", {
                  valueAsNumber: true,
                })}
              >
                <TextField.Slot></TextField.Slot>
                <TextField.Slot>Days</TextField.Slot>
              </TextField.Root>
            </Box>
            {dateMonitoredUntil && !isNaN(dateMonitoredUntil.getTime()) && (
              <HelperText status="info" size="sm" mt="3">
                Feature will be monitored until{" "}
                {dateMonitoredUntil.toLocaleDateString()} if started today
              </HelperText>
            )}
          </div>
        </div>
      </>
    );
  };
  const renderVariationFieldSelector = () => {
    return (
      <>
        <Grid
          columns="auto auto 1fr 1fr"
          rows="auto auto auto"
          gapX="5"
          gapY="3"
          align={feature.valueType === "json" ? "start" : "center"}
          mb="6"
        >
          <Text as="label" weight="medium">
            Variation
          </Text>
          <Text as="label" weight="medium">
            Traffic
          </Text>
          <Text as="label" weight="medium">
            Value to Force
          </Text>
          <Flex align="end" justify="end">
            {!disableFields && (
              <Text
                color="purple"
                size="1"
                weight="medium"
                style={{ cursor: "pointer" }}
                onClick={() => {
                  setControlValueDisabled(!controlValueDisabled);
                }}
              >
                {controlValueDisabled ? (
                  <>
                    <PiLockBold /> Unlock to edit &apos;Control&apos;
                  </>
                ) : (
                  <>
                    <PiLockOpenBold /> Lock editing &apos;Control&apos;
                  </>
                )}
              </Text>
            )}
          </Flex>

          <Text as="label">
            Control{" "}
            <Tooltip body="The baseline that the rollout value will be compared against" />
          </Text>
          <Text>50%</Text>
          <Box width="100%" style={{ gridColumn: "3 / span 2" }}>
            <FeatureValueField
              id="controlValue"
              value={form.watch("controlValue")}
              setValue={(v) => form.setValue("controlValue", v)}
              valueType={feature.valueType}
              feature={feature}
              renderJSONInline={true}
              disabled={disableFields || controlValueDisabled}
              codeInputDefaultHeight={FIVE_LINES_HEIGHT}
            />
          </Box>
          <Box
            style={{
              gridColumn: "1 / 5",
              borderBottom: "1px solid var(--gray-6)",
              height: "1px",
              margin: "0.5rem 0",
            }}
          />
          <Text as="label">Rollout value</Text>
          <Text as="label">50%</Text>
          <Box width="100%" style={{ gridColumn: "3 / span 2" }}>
            <FeatureValueField
              id="variationValue"
              value={form.watch("variationValue")}
              setValue={(v) => form.setValue("variationValue", v)}
              valueType={feature.valueType}
              feature={feature}
              renderJSONInline={true}
              disabled={disableFields}
              codeInputDefaultHeight={FIVE_LINES_HEIGHT}
            />
          </Box>
        </Grid>
      </>
    );
  };

  return (
    <>
      <Text size="2" as="div" mb="4" color="gray">
        This rule runs an A/B test for a short period of time while monitoring
        guardrail metrics for regressions. Based on the results, you can choose
        whether to revert the feature or release it to 100% of users.
      </Text>
      <Text as="label" weight="medium" size="2" mb="2">
        Description
      </Text>
      <TextField.Root
        mb="6"
        maxLength={MAX_DESCRIPTION_LENGTH}
        {...form.register("description")}
        placeholder="Short human-readable description of the safe rollout"
      />
      <RuleEnvironmentScopeField {...envScope} mt="2" mb="7" />
      <RuleProjectScopeField {...projectScope} mb="7" />
      {renderVariationFieldSelector()}
      {renderDataAndMetrics()}
      <ScheduleInputs
        defaultValue={defaultValues.scheduleRules || []}
        onChange={(value) => form.setValue("scheduleRules", value)}
        disabled={disableFields}
        scheduleToggleEnabled={scheduleToggleEnabled}
        setScheduleToggleEnabled={setScheduleToggleEnabled}
      />
      <Checkbox
        id="autoRollback"
        value={form.watch("safeRolloutFields.autoRollback")}
        setValue={(v) => form.setValue("safeRolloutFields.autoRollback", v)}
        disabled={disableFields}
        label="Auto Rollback"
        weight="bold"
        description="Automatically rollback when unhealthy or a guardrail fails"
        mb="4"
      />

      <div className="mt-3">{renderTargeting()}</div>
    </>
  );
}
