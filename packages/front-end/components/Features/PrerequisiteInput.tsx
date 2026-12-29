import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FeatureInterface, FeaturePrerequisite } from "shared/types/feature";
import {
  entityTargetsProject,
  getDefaultPrerequisiteCondition,
} from "shared/util";
import { getConnectionsSDKCapabilities } from "shared/sdk-versioning";
import { PiXBold, PiPlusCircleBold, PiCaretRightFill } from "react-icons/pi";
import { RxInfoCircled } from "react-icons/rx";
import {
  Box,
  Flex,
  IconButton,
  Tooltip as RadixTooltip,
  Separator,
} from "@radix-ui/themes";
import Collapsible from "react-collapsible";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import { useArrayIncrementer } from "@/hooks/useIncrementer";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import Text from "@/ui/Text";
import useSDKConnections from "@/hooks/useSDKConnections";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import {
  TargetingConditionsCard,
  AddConditionButton,
  ConditionRow,
  ConditionRowHeader,
} from "@/components/Features/TargetingConditionsCard";
import PrerequisiteFeatureSelector, {
  FeatureOptionMeta,
} from "@/components/Features/PrerequisiteFeatureSelector";
import PrerequisiteStatesTable, {
  MinimalFeatureInfo,
} from "@/components/Features/PrerequisiteStatesTable";
import PrerequisiteAlerts from "@/components/Features/PrerequisiteAlerts";
import {
  useBatchPrerequisiteStates,
  PrerequisiteStateResult,
} from "@/hooks/usePrerequisiteStates";
import { condToJson, hasAtMostOneRow, jsonToConds } from "@/services/features";
import SelectField, {
  FormatOptionLabelType,
} from "@/components/Forms/SelectField";
import Field from "@/components/Forms/Field";
import StringArrayField from "@/ui/StringArrayField";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import Link from "@/ui/Link";
import RadioGroup from "@/ui/RadioGroup";
import Switch from "@/ui/Switch";
import Tooltip from "@/components/Tooltip/Tooltip";
import CaseInsensitiveToggle from "@/components/Features/CaseInsensitiveToggle";
import FormatJsonAction from "@/components/Features/FormatJsonAction";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import {
  describeJsonWarning,
  describeRowWarning,
  getPrerequisiteWarnings,
} from "@/services/conditionWarnings";
import {
  datatypeSupportsCaseInsensitive,
  getDisplayOperator,
  isCaseInsensitiveOperator,
  operatorSupportsCaseInsensitive,
  withOperatorCaseInsensitivity,
} from "./ConditionInput";
import {
  formatOperatorLabel,
  getPrereqOperators,
} from "./conditionOperatorOptions";

export interface RuleCyclicResult {
  wouldBeCyclic: boolean;
  cyclicFeatureId: string | null;
}

interface Props {
  value: FeaturePrerequisite[];
  setValue: (prerequisites: FeaturePrerequisite[]) => void;
  feature?: FeatureInterface;
  project?: string;
  environments: string[];
  setPrerequisiteTargetingSdkIssues: (b: boolean) => void;
  slimMode?: boolean;
  emptyText?: string;
  label?: string;
  labelActions?: ReactNode;
  locked?: boolean;
  addRemoveMode?: boolean;
  addRemoveValue?: "set" | "remove";
  onAddRemoveValueChange?: (value: "set" | "remove") => void;
  onRemoveEffect?: () => void;
  setModeLabel?: string;
  removeModeLabel?: string;
  onRuleCyclicChange?: (result: RuleCyclicResult) => void;
}

export default function PrerequisiteInput({
  value,
  setValue,
  feature,
  project,
  environments,
  setPrerequisiteTargetingSdkIssues,
  slimMode,
  emptyText,
  label = "Target by Prerequisite Features",
  labelActions,
  locked,
  addRemoveMode,
  addRemoveValue,
  onAddRemoveValueChange,
  onRemoveEffect,
  setModeLabel,
  removeModeLabel,
  onRuleCyclicChange,
}: Props) {
  const { features: featureNames } = useFeatureMetaInfo({
    includeDefaultValue: true,
  });
  const { projects } = useDefinitions();
  const valueStr = JSON.stringify(value);

  const [conditionKeys, forceConditionRender] = useArrayIncrementer();
  const [advancedMode, setAdvancedMode] = useState<boolean[]>([]);

  const { data: sdkConnectionsData } = useSDKConnections();
  const hasSDKWithPrerequisites = getConnectionsSDKCapabilities({
    connections: sdkConnectionsData?.connections ?? [],
    project: (feature ? feature?.project : project) ?? "",
  }).includes("prerequisites");

  const { hasCommercialFeature } = useUser();
  const hasPrerequisitesCommercialFeature = hasCommercialFeature(
    "prerequisite-targeting",
  );

  useEffect(() => {
    if (advancedMode.length !== value.length) {
      const parentValueMaps = value.map((v) => {
        const parentFeatureMeta = featureNames.find((f) => f.id === v.id);
        const map = new Map();
        if (parentFeatureMeta?.valueType) {
          map.set("value", {
            attribute: "value",
            datatype: parentFeatureMeta.valueType,
            array: false,
            identifier: false,
            enum: [],
            archived: false,
          });
        }
        return map;
      });

      setAdvancedMode(
        value.map((v, i) => !hasAtMostOneRow(v.condition, parentValueMaps[i])),
      );
    }
  }, [value.length, featureNames, value, advancedMode.length]);

  useEffect(() => {
    const updates: Array<{ index: number; condStr: string }> = [];

    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      const parentFeatureMeta = featureNames.find((f) => f.id === v.id);
      const parentCondition = v.condition;
      if (parentFeatureMeta && parentFeatureMeta.defaultValue !== undefined) {
        if (parentCondition === "" || parentCondition === "{}") {
          const condStr = getDefaultPrerequisiteCondition({
            valueType: parentFeatureMeta.valueType,
          });
          updates.push({ index: i, condStr });
        }
      }
    }

    if (updates.length > 0) {
      const newValue = [...value];
      updates.forEach(({ index, condStr }) => {
        newValue[index] = {
          id: value[index].id,
          condition: condStr,
        };
        forceConditionRender(index);
      });
      setValue(newValue);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueStr, featureNames]);

  const isSingleEnvironment = environments.length === 1;
  const targetFeatureId = feature?.id || "";
  const hasTargetFeature = !!targetFeatureId;

  const featureIdsToFetch = useMemo(() => {
    if (value.length === 0) {
      return [];
    }
    const selectedIds = value.map((v) => v.id).filter(Boolean);
    const dropdownIds = featureNames
      .filter((f) => f.id !== feature?.id)
      .map((f) => f.id);
    return [...new Set([...selectedIds, ...dropdownIds])];
  }, [value, featureNames, feature?.id]);

  const { results: batchStates, loading: batchStatesLoading } =
    useBatchPrerequisiteStates({
      baseFeatureId: targetFeatureId,
      featureIds: featureIdsToFetch,
      environments,
      isExperiment: !hasTargetFeature,
      enabled: featureIdsToFetch.length > 0 && environments.length > 0,
    });

  const featuresStates: Record<
    string,
    Record<string, PrerequisiteStateResult>
  > = useMemo(() => {
    if (!batchStates) return {};
    const states: Record<string, Record<string, PrerequisiteStateResult>> = {};
    Object.entries(batchStates).forEach(([featureId, data]) => {
      states[featureId] = data.states;
    });
    return states;
  }, [batchStates]);

  const wouldBeCyclicStates: Record<string, boolean> = useMemo(() => {
    if (!batchStates) return {};
    const cyclic: Record<string, boolean> = {};
    Object.entries(batchStates).forEach(([featureId, data]) => {
      cyclic[featureId] = data.wouldBeCyclic;
    });
    return cyclic;
  }, [batchStates]);

  // Derive rule-level cyclic state from the batch wouldBeCyclic flags.
  const prevCyclicRef = useRef<{
    wouldBeCyclic: boolean;
    cyclicFeatureId: string | null;
  }>({
    wouldBeCyclic: false,
    cyclicFeatureId: null,
  });
  useEffect(() => {
    if (!onRuleCyclicChange) return;
    let result: { wouldBeCyclic: boolean; cyclicFeatureId: string | null } = {
      wouldBeCyclic: false,
      cyclicFeatureId: null,
    };
    for (const v of value) {
      if (v.id && wouldBeCyclicStates[v.id]) {
        result = { wouldBeCyclic: true, cyclicFeatureId: v.id };
        break;
      }
    }
    const prev = prevCyclicRef.current;
    if (
      prev.wouldBeCyclic !== result.wouldBeCyclic ||
      prev.cyclicFeatureId !== result.cyclicFeatureId
    ) {
      prevCyclicRef.current = result;
      onRuleCyclicChange(result);
    }
  }, [onRuleCyclicChange, value, wouldBeCyclicStates]);

  const prereqStatesArr = useMemo(
    () =>
      value.map((v) => {
        if (!v.id) return null;
        return featuresStates[v.id] || null;
      }),
    [value, featuresStates],
  );

  const blockedBySdkLimitations = useMemo(() => {
    for (let i = 0; i < value.length; i++) {
      const prereqStates = prereqStatesArr[i];
      if (!prereqStates) continue;
      const hasConditionalState = Object.values(prereqStates).some(
        (s) => s.state === "conditional",
      );
      if (!hasSDKWithPrerequisites && hasConditionalState) {
        return true;
      }
    }
    return false;
  }, [prereqStatesArr, hasSDKWithPrerequisites, value.length]);

  useEffect(() => {
    setPrerequisiteTargetingSdkIssues(blockedBySdkLimitations);
  }, [blockedBySdkLimitations, setPrerequisiteTargetingSdkIssues]);

  const projectMap = useMemo(() => {
    const map = new Map<string, string>();
    projects.forEach((p) => {
      map.set(p.id, p.name);
    });
    return map;
  }, [projects]);

  const allFeatureOptions = featureNames
    .filter((f) => f.id !== feature?.id)
    .filter((f) => !f.archived)
    .map((f) => {
      const featureStates = featuresStates[f.id] || {};
      const prodEnv = environments.find(
        (env) => env === "production" || env === "prod",
      );
      const targetEnv = isSingleEnvironment ? environments[0] : prodEnv;

      const conditional = targetEnv
        ? featureStates[targetEnv]?.state === "conditional"
        : Object.values(featureStates).some((s) => s.state === "conditional");
      const cyclic = targetEnv
        ? featureStates[targetEnv]?.state === "cyclic"
        : false;
      const wouldBeCyclic = wouldBeCyclicStates[f.id] || false;

      const states = targetEnv
        ? [featureStates[targetEnv]].filter(Boolean)
        : [];
      const allDeterministic =
        states.length > 0 && states.every((s) => s.state === "deterministic");

      const deterministicLive =
        allDeterministic &&
        states.every((s) => s.value !== null && s.value !== "false");
      const deterministicNotLive =
        allDeterministic && states.every((s) => s.value === null);
      const deterministicFalse =
        allDeterministic && states.every((s) => s.value === "false");

      const disabled =
        (!hasSDKWithPrerequisites && conditional) || cyclic || wouldBeCyclic;
      const projectId = f.project || "";
      const projectName = projectId ? projectMap.get(projectId) : null;
      const targetingProjectNames = (f.targetingProjects ?? [])
        .filter((id) => id && id !== projectId)
        .map((id) => projectMap.get(id) || id);
      return {
        label: f.id,
        value: f.id,
        meta: {
          conditional,
          cyclic,
          wouldBeCyclic,
          disabled,
          deterministicLive,
          deterministicNotLive,
          deterministicFalse,
        } as FeatureOptionMeta,
        project: projectId,
        projectName,
        targetingProjectNames,
        targetingAllProjects: !!f.targetingAllProjects,
        valueType: f.valueType,
        configBackingKey: f.configBackingKey,
        tags: f.tags,
        description: f.description,
        states: featuresStates[f.id],
      };
    });

  allFeatureOptions.sort((a, b) => {
    if (a.meta?.disabled && !b.meta?.disabled) return 1;
    if (!a.meta?.disabled && b.meta?.disabled) return -1;
    return 0;
  });

  const featureProject = (feature ? feature?.project : project) || "";

  // Pre-compute parent value maps for all prerequisites (avoid hooks in map)
  const parentValueMaps = useMemo(() => {
    return value.map((v) => {
      const parentFeatureMeta = featureNames.find((f) => f.id === v.id);
      const map = new Map();
      if (parentFeatureMeta?.valueType) {
        map.set("value", {
          attribute: "value",
          datatype: parentFeatureMeta.valueType,
          array: false,
          identifier: false,
          enum: [],
          archived: false,
        });
      }
      return map;
    });
  }, [value, featureNames]);

  const prerequisiteWarnings = useMemo(
    () => getPrerequisiteWarnings(value, parentValueMaps),
    [value, parentValueMaps],
  );

  const updateCondition = (i: number, newCondition: string) => {
    setValue([
      ...value.slice(0, i),
      {
        id: value[i].id,
        condition: newCondition,
      },
      ...value.slice(i + 1),
    ]);
  };

  const header = (label || labelActions) && (
    <Flex mb="1" justify="between" align="center">
      <PremiumTooltip
        commercialFeature="prerequisite-targeting"
        premiumText="Prerequisite targeting is available for Enterprise customers"
      >
        {slimMode ? (
          <Text as="div" size="md" weight="semibold" color="text-mid">
            {label}
          </Text>
        ) : (
          <Text as="div" size="md" weight="semibold">
            {label}
          </Text>
        )}
      </PremiumTooltip>
      {labelActions}
    </Flex>
  );
  const showAddRemoveSelector =
    !!addRemoveMode && !!addRemoveValue && !!onAddRemoveValueChange;
  const addRemoveSelector = showAddRemoveSelector ? (
    <RadioGroup
      mt="2"
      gap="0"
      value={addRemoveValue}
      setValue={(v) => onAddRemoveValueChange(v as "set" | "remove")}
      options={[
        { value: "set", label: setModeLabel ?? "Set targeting" },
        { value: "remove", label: removeModeLabel ?? "Remove targeting" },
      ]}
      labelSize="md"
    />
  ) : null;
  useEffect(() => {
    if (!showAddRemoveSelector || addRemoveValue !== "set") return;
    if (value.length > 0) return;
    setValue([{ id: "", condition: "{}" }]);
  }, [showAddRemoveSelector, addRemoveValue, value, setValue]);

  const addPrerequisiteLinkBody = (
    <Link
      mt="2"
      disabled={!hasPrerequisitesCommercialFeature || locked}
      onClick={() => setValue([{ id: "", condition: "{}" }])}
    >
      <Text weight="semibold" size="md">
        <PiPlusCircleBold className="mr-1" />
        Add prerequisite targeting
      </Text>
    </Link>
  );
  // The label already carries the plan badge.
  const addPrerequisiteLink = label ? (
    addPrerequisiteLinkBody
  ) : (
    <PremiumTooltip commercialFeature="prerequisite-targeting">
      {addPrerequisiteLinkBody}
    </PremiumTooltip>
  );

  const content = (
    <Box mb="0">
      {value.length === 0 && (emptyText || !slimMode) && (
        <Text
          color="text-low"
          fontStyle="italic"
          mb="2"
          size={slimMode ? "sm" : undefined}
        >
          {emptyText || "No prerequisite targeting applied"}
        </Text>
      )}
      {value.length > 0 ? (
        <TargetingConditionsCard
          targetingType="prerequisite"
          total={value.length}
          slimMode={slimMode}
          advancedToggle={
            value.length > 0 &&
            featureNames.find((f) => f.id === value[0].id) &&
            hasAtMostOneRow(value[0].condition, parentValueMaps[0]) ? (
              <Switch
                value={advancedMode[0]}
                onChange={(checked) => {
                  const newAdvancedMode = [...advancedMode];
                  newAdvancedMode[0] = checked;
                  setAdvancedMode(newAdvancedMode);
                }}
                label="Advanced"
                size="sm"
                disabled={locked}
              />
            ) : undefined
          }
          addButton={
            hasPrerequisitesCommercialFeature ? (
              <AddConditionButton
                disabled={locked}
                onClick={() => {
                  setValue([
                    ...value,
                    {
                      id: "",
                      condition: "{}",
                    },
                  ]);
                }}
              >
                Add prerequisite
              </AddConditionButton>
            ) : undefined
          }
        >
          {value.map((v, i) => {
            const parentFeatureMeta = featureNames.find((f) => f.id === v.id);
            const parentFeature: MinimalFeatureInfo | undefined =
              parentFeatureMeta && parentFeatureMeta.defaultValue !== undefined
                ? {
                    id: parentFeatureMeta.id,
                    project: parentFeatureMeta.project,
                    valueType: parentFeatureMeta.valueType,
                    defaultValue: parentFeatureMeta.defaultValue,
                  }
                : undefined;
            const prereqStates = prereqStatesArr[i];
            const hasConditionalState = Object.values(prereqStates || {}).some(
              (s) => s.state === "conditional",
            );

            const parentValueMap = parentValueMaps[i];
            const conds = jsonToConds(v.condition, parentValueMap) || [];
            const fitsSimpleEditor = hasAtMostOneRow(
              v.condition,
              parentValueMap,
            );
            const isAdvanced = advancedMode[i] || !fitsSimpleEditor;
            const warning = prerequisiteWarnings.get(i);
            const warningText = !warning
              ? undefined
              : warning.otherIndex === i
                ? describeJsonWarning(warning, "condition")
                : describeRowWarning(warning, i, `${v.id} prerequisite`);

            return (
              <React.Fragment key={`${i}-${v.id}-${conditionKeys[i] ?? 0}`}>
                {i > 0 && (
                  <Separator
                    style={{
                      width: "100%",
                      backgroundColor: "var(--slate-a3)",
                    }}
                  />
                )}

                <Box>
                  {i > 0 && (
                    <ConditionRowHeader
                      label="AND"
                      advancedToggle={
                        parentFeature && fitsSimpleEditor ? (
                          <Switch
                            value={isAdvanced}
                            onChange={(checked) => {
                              const newAdvancedMode = [...advancedMode];
                              newAdvancedMode[i] = checked;
                              setAdvancedMode(newAdvancedMode);
                            }}
                            label="Advanced"
                            size="sm"
                            disabled={locked}
                          />
                        ) : undefined
                      }
                    />
                  )}

                  {!isAdvanced ? (
                    <>
                      <ConditionRow
                        widthMode="stacked"
                        attributeSlot={
                          <PrerequisiteFeatureSelector
                            disabled={locked}
                            value={v.id}
                            onChange={(featureId) => {
                              const meta = featureNames.find(
                                (f) => f.id === featureId,
                              );
                              const condition = getDefaultPrerequisiteCondition(
                                meta
                                  ? { valueType: meta.valueType }
                                  : undefined,
                              );
                              setValue([
                                ...value.slice(0, i),
                                { id: featureId, condition },
                                ...value.slice(i + 1),
                              ]);
                            }}
                            featureOptions={allFeatureOptions}
                            featureProject={featureProject}
                            environments={environments}
                            hasSDKWithPrerequisites={hasSDKWithPrerequisites}
                            outlineStyle={warning ? "warning" : undefined}
                          />
                        }
                        warning={warningText}
                        operatorSlot={
                          !v.id ? null : (
                            <SelectField
                              size="legacy"
                              disabled={locked}
                              value={getDisplayOperator(
                                conds?.[0]?.[0]?.operator || "",
                              )}
                              options={getPrereqOperators(
                                parentFeatureMeta?.valueType,
                              )}
                              sort={false}
                              formatOptionLabel={
                                formatOperatorLabel as FormatOptionLabelType
                              }
                              onChange={(op) => {
                                if (!conds?.[0]?.[0]) return;
                                const newConds = [...conds[0]];
                                newConds[0] = {
                                  ...newConds[0],
                                  operator: withOperatorCaseInsensitivity(
                                    op,
                                    isCaseInsensitiveOperator(
                                      conds[0][0].operator,
                                    ),
                                  ),
                                };
                                updateCondition(
                                  i,
                                  condToJson([newConds], parentValueMap),
                                );
                              }}
                              extraIndicator={
                                conds?.[0]?.[0] &&
                                operatorSupportsCaseInsensitive(
                                  conds[0][0].operator,
                                ) &&
                                datatypeSupportsCaseInsensitive(
                                  parentFeatureMeta?.valueType,
                                ) ? (
                                  <CaseInsensitiveToggle
                                    on={isCaseInsensitiveOperator(
                                      conds[0][0].operator,
                                    )}
                                    disabled={locked}
                                    onToggle={() => {
                                      const newConds = [...conds[0]];
                                      newConds[0] = {
                                        ...newConds[0],
                                        operator: withOperatorCaseInsensitivity(
                                          getDisplayOperator(
                                            conds[0][0].operator,
                                          ),
                                          !isCaseInsensitiveOperator(
                                            conds[0][0].operator,
                                          ),
                                        ),
                                      };
                                      updateCondition(
                                        i,
                                        condToJson([newConds], parentValueMap),
                                      );
                                    }}
                                  />
                                ) : undefined
                              }
                            />
                          )
                        }
                        valueSlot={
                          !v.id || !conds?.[0]?.[0] ? null : ![
                              "$exists",
                              "$notExists",
                              "$true",
                              "$false",
                              "$empty",
                              "$notEmpty",
                            ].includes(conds[0][0].operator) ? (
                            ["$in", "$nin", "$ini", "$nini"].includes(
                              conds?.[0]?.[0]?.operator,
                            ) ? (
                              <StringArrayField
                                legacyHeight
                                disabled={locked}
                                containerClassName="w-100"
                                value={
                                  conds[0][0].value
                                    ? conds[0][0].value.trim().split(",")
                                    : []
                                }
                                onChange={(values) => {
                                  const newConds = [...conds[0]];
                                  newConds[0] = {
                                    ...newConds[0],
                                    value: values.join(","),
                                  };
                                  updateCondition(
                                    i,
                                    condToJson([newConds], parentValueMap),
                                  );
                                }}
                                placeholder={
                                  parentFeatureMeta?.valueType === "number"
                                    ? "1, 2..."
                                    : "value 1, value 2..."
                                }
                                delimiters={["Enter", "Tab", ","]}
                                required
                              />
                            ) : parentFeatureMeta?.valueType === "number" ? (
                              <Field
                                size="legacy"
                                disabled={locked}
                                type="number"
                                step="any"
                                value={conds[0][0].value}
                                onChange={(e) => {
                                  const newConds = [...conds[0]];
                                  newConds[0] = {
                                    ...newConds[0],
                                    value: e.target.value,
                                  };
                                  updateCondition(
                                    i,
                                    condToJson([newConds], parentValueMap),
                                  );
                                }}
                                required
                              />
                            ) : (
                              <Field
                                size="legacy"
                                disabled={locked}
                                value={conds[0][0].value}
                                onChange={(e) => {
                                  const newConds = [...conds[0]];
                                  newConds[0] = {
                                    ...newConds[0],
                                    value: e.target.value,
                                  };
                                  updateCondition(
                                    i,
                                    condToJson([newConds], parentValueMap),
                                  );
                                }}
                                required
                              />
                            )
                          ) : null
                        }
                        removeSlot={
                          <RadixTooltip content="Remove prerequisite">
                            <IconButton
                              type="button"
                              color="gray"
                              variant="ghost"
                              radius="full"
                              size="1"
                              disabled={locked}
                              onClick={() => {
                                if (
                                  showAddRemoveSelector &&
                                  value.length === 1
                                ) {
                                  if (onRemoveEffect) {
                                    onRemoveEffect();
                                  } else {
                                    onAddRemoveValueChange?.("remove");
                                  }
                                  return;
                                }
                                setValue([
                                  ...value.slice(0, i),
                                  ...value.slice(i + 1),
                                ]);
                              }}
                            >
                              <PiXBold size={16} />
                            </IconButton>
                          </RadixTooltip>
                        }
                      />
                    </>
                  ) : (
                    // Advanced mode - only show feature selector
                    <>
                      <ConditionRow
                        widthMode="stacked"
                        attributeSlot={
                          <PrerequisiteFeatureSelector
                            disabled={locked}
                            value={v.id}
                            onChange={(featureId) => {
                              const meta = featureNames.find(
                                (f) => f.id === featureId,
                              );
                              const condition = getDefaultPrerequisiteCondition(
                                meta
                                  ? { valueType: meta.valueType }
                                  : undefined,
                              );
                              setValue([
                                ...value.slice(0, i),
                                { id: featureId, condition },
                                ...value.slice(i + 1),
                              ]);
                            }}
                            featureOptions={allFeatureOptions}
                            featureProject={featureProject}
                            environments={environments}
                            hasSDKWithPrerequisites={hasSDKWithPrerequisites}
                            outlineStyle={warning ? "warning" : undefined}
                          />
                        }
                        operatorSlot={null}
                        valueSlot={null}
                        removeSlot={
                          <RadixTooltip content="Remove prerequisite">
                            <IconButton
                              type="button"
                              color="gray"
                              variant="ghost"
                              radius="full"
                              size="1"
                              disabled={locked}
                              onClick={() => {
                                if (
                                  showAddRemoveSelector &&
                                  value.length === 1
                                ) {
                                  if (onRemoveEffect) {
                                    onRemoveEffect();
                                  } else {
                                    onAddRemoveValueChange?.("remove");
                                  }
                                  return;
                                }
                                setValue([
                                  ...value.slice(0, i),
                                  ...value.slice(i + 1),
                                ]);
                              }}
                            >
                              <PiXBold size={16} />
                            </IconButton>
                          </RadixTooltip>
                        }
                      />
                    </>
                  )}

                  {isAdvanced && parentFeature && (
                    <Box
                      mt="2"
                      style={{
                        paddingRight: "calc(var(--space-3) + var(--space-4))",
                      }}
                    >
                      <CodeTextArea
                        disabled={locked}
                        language="json"
                        value={v.condition}
                        setValue={(newVal) => updateCondition(i, newVal)}
                        minLines={3}
                        maxLines={6}
                        showCopyButton={!locked}
                        showFullscreenButton={!locked}
                        actions={
                          locked ? null : (
                            <FormatJsonAction
                              value={v.condition}
                              setValue={(newVal) => updateCondition(i, newVal)}
                            />
                          )
                        }
                      />
                      <Box>
                        <Text color="text-low" size="sm">
                          <code>{`"value"`}</code> refers to the
                          prerequisite&apos;s evaluated value.
                          <Tooltip
                            body={
                              <div>
                                Example: <code>{`{"value": {"$gt": 3}}`}</code>
                              </div>
                            }
                            className="ml-2"
                            flipTheme={false}
                          >
                            <RxInfoCircled
                              className="text-info hover-underline"
                              style={{ verticalAlign: "middle" }}
                            />
                          </Tooltip>
                        </Text>
                      </Box>
                      {warningText && (
                        <HelperText status="warning" mt="2">
                          {warningText}
                        </HelperText>
                      )}
                    </Box>
                  )}

                  {parentFeature && (
                    <Box my="3">
                      <Collapsible
                        trigger={
                          <Link>
                            <Text color="text-low">
                              <PiCaretRightFill className="chevron mr-1" />
                              Details
                            </Text>
                          </Link>
                        }
                        transitionTime={100}
                      >
                        <PrerequisiteStatesTable
                          parentFeature={parentFeature}
                          prereqStates={prereqStates}
                          environments={environments}
                          loading={batchStatesLoading}
                        />
                      </Collapsible>
                    </Box>
                  )}

                  {parentFeature &&
                    !!parentFeature.project &&
                    !entityTargetsProject(parentFeature, featureProject) && (
                      <Callout
                        status="warning"
                        mb="2"
                        size="sm"
                        id="prerequisite-project-mismatch--field"
                        dismissible={true}
                      >
                        Project mismatch. Prerequisite evaluation may fail for
                        SDK Connections with non-overlapping project scope.
                      </Callout>
                    )}

                  {parentFeature && hasConditionalState && (
                    <PrerequisiteAlerts
                      environments={environments}
                      project={parentFeature.project || ""}
                      size="small"
                      mb="0"
                    />
                  )}
                </Box>
              </React.Fragment>
            );
          })}
        </TargetingConditionsCard>
      ) : null}
    </Box>
  );
  return (
    <Box>
      {(label || labelActions) && header}
      {addRemoveSelector}
      {showAddRemoveSelector && addRemoveValue === "remove" ? null : content}
      {!showAddRemoveSelector && value.length === 0 && addPrerequisiteLink}
    </Box>
  );
}
