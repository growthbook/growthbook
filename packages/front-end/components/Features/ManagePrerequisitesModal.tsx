import { FeatureInterface, FeaturePrerequisite } from "shared/types/feature";
import { Fragment, useMemo, useState } from "react";
import isEqual from "lodash/isEqual";
import {
  entityTargetsProject,
  filterEnvironmentsByFeature,
  getDefaultPrerequisiteCondition,
  getMalformedPrereqConditionError,
} from "shared/util";
import { getConnectionsSDKCapabilities } from "shared/sdk-versioning";
import {
  Box,
  Flex,
  IconButton,
  Separator,
  Tooltip as RadixTooltip,
} from "@radix-ui/themes";
import { PiXBold } from "react-icons/pi";
import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";
import PrerequisiteStatesTable from "@/components/Features/PrerequisiteStatesTable";
import { getPrerequisites, useEnvironments } from "@/services/features";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import track, { entityTrackingHash } from "@/services/track";
import ValueDisplay from "@/components/Features/ValueDisplay";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import Tooltip from "@/components/Tooltip/Tooltip";
import useSDKConnections from "@/hooks/useSDKConnections";
import PrerequisiteFeatureSelector from "@/components/Features/PrerequisiteFeatureSelector";
import PrerequisiteAlerts from "@/components/Features/PrerequisiteAlerts";
import {
  AddConditionButton,
  ConditionRow,
} from "@/components/Features/TargetingConditionsCard";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import { ConflictShell } from "@/components/DraftConflicts/ConflictContext";
import Button from "@/ui/Button";
import { useBatchPrerequisiteStates } from "@/hooks/usePrerequisiteStates";
import DraftSelectorForChanges, {
  DraftMode,
} from "@/components/Features/DraftSelectorForChanges";
import { DraftChangeMark } from "@/components/Features/DraftChangesPopover";
import { useDefaultDraft } from "@/hooks/useDefaultDraft";

const BLANK: FeaturePrerequisite = { id: "", condition: "" };

const removedFrom = (
  live: FeaturePrerequisite[],
  current: FeaturePrerequisite[],
) => live.filter((p) => !current.some((row) => row.id === p.id));

// Puts one back after whichever of the ones ahead of it are still there.
function restore(
  rows: FeaturePrerequisite[],
  id: string,
  source: FeaturePrerequisite[],
): FeaturePrerequisite[] {
  const from = source.findIndex((p) => p.id === id);
  const kept = rows.filter((row) => row.id);
  const ahead = source.slice(0, from).map((p) => p.id);
  const at = kept.findLastIndex((row) => ahead.includes(row.id)) + 1;
  return [...kept.slice(0, at), source[from], ...kept.slice(at)];
}

// Counts the ones a draft removes too, since they're still listed.
export function prerequisitesActionLabel(count: number): string {
  if (!count) return "Add prerequisite";
  return count === 1 ? "Manage prerequisite" : "Manage prerequisites";
}

// Adds, swaps and removes a flag's own prerequisites, saved together.
export default function ManagePrerequisitesModal({
  close,
  feature,
  live,
  revisionList,
  gatedEnvSet,
  mutate,
  setVersion,
}: {
  close: () => void;
  feature: FeatureInterface;
  // The published ones, to show what's staged for removal.
  live: FeaturePrerequisite[];
  revisionList: MinimalFeatureRevisionInterface[];
  gatedEnvSet: Set<string> | "all" | "none";
  mutate: () => Promise<unknown>;
  setVersion: (version: number) => void;
}) {
  const { features: featureNames, loading: featuresLoading } =
    useFeatureMetaInfo({
      includeDefaultValue: true,
    });
  const { projects } = useDefinitions();
  const { hasCommercialFeature } = useUser();
  const allEnvironments = useEnvironments();
  const envs = filterEnvironmentsByFeature(allEnvironments, feature).map(
    (e) => e.id,
  );
  const { apiCall } = useAuth();

  // Pinned at open: the save replaces the whole list, so the server checks it
  // still starts from this one.
  const [baseline, setBaseline] = useState(() => getPrerequisites(feature));
  const startingRows = (list: FeaturePrerequisite[]) =>
    list.length || live.length ? list : [BLANK];
  const [rows, setRows] = useState(() => startingRows(baseline));
  const removed = removedFrom(live, rows);
  // The target draft's own list, when it isn't the baseline.
  const [conflict, setConflict] = useState<FeaturePrerequisite[] | null>(null);

  const defaultDraft = useDefaultDraft(revisionList);
  const [mode, setMode] = useState<DraftMode>(
    defaultDraft !== null ? "existing" : "new",
  );
  const [selectedDraft, setSelectedDraft] = useState<number | null>(
    defaultDraft,
  );

  const { data: sdkConnectionsData } = useSDKConnections();
  const hasSDKWithPrerequisites = getConnectionsSDKCapabilities({
    connections: sdkConnectionsData?.connections ?? [],
    project: feature.project ?? "",
  }).includes("prerequisites");

  const featureIds = useMemo(
    () => featureNames.filter((f) => f.id !== feature.id).map((f) => f.id),
    [featureNames, feature.id],
  );
  const { results: batchStates, loading: statesLoading } =
    useBatchPrerequisiteStates({
      baseFeatureId: feature.id,
      featureIds,
      environments: envs,
      enabled: featureIds.length > 0 && envs.length > 0,
    });

  const featureProject = feature.project || "";
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  // One environment stands in for the rest where there's an obvious one.
  const targetEnv =
    envs.length === 1
      ? envs[0]
      : envs.find((env) => env === "production" || env === "prod");
  const featureOptions = featureNames
    .filter((f) => f.id !== feature.id && f.valueType === "boolean")
    .map((f) => {
      const states = batchStates?.[f.id]?.states ?? {};
      const target = targetEnv ? states[targetEnv] : undefined;
      const conditional = targetEnv
        ? target?.state === "conditional"
        : Object.values(states).some((s) => s.state === "conditional");
      const cyclic = target?.state === "cyclic";
      const wouldBeCyclic = batchStates?.[f.id]?.wouldBeCyclic ?? false;
      const deterministic = target?.state === "deterministic";
      return {
        label: f.id,
        value: f.id,
        archived: f.archived,
        meta: {
          conditional,
          cyclic,
          wouldBeCyclic,
          disabled:
            (!hasSDKWithPrerequisites && conditional) ||
            cyclic ||
            wouldBeCyclic,
          deterministicLive:
            deterministic && target.value !== null && target.value !== "false",
          deterministicNotLive: deterministic && target.value === null,
          deterministicFalse: deterministic && target.value === "false",
        },
        project: f.project || "",
        projectName: f.project ? projectNames.get(f.project) : null,
        valueType: f.valueType,
        configBackingKey: f.configBackingKey,
        tags: f.tags,
        description: f.description,
        states,
      };
    })
    .sort((a, b) => Number(a.meta.disabled) - Number(b.meta.disabled));

  const isUnchanged = (row: FeaturePrerequisite) =>
    baseline.some((p) => isEqual(p, row));
  const details = rows.map((row) => {
    const meta = featureNames.find((f) => f.id === row.id);
    const states = batchStates?.[row.id]?.states ?? null;
    const conditional = Object.values(states ?? {}).some(
      (s) => s.state === "conditional",
    );
    const cyclic = batchStates?.[row.id]?.wouldBeCyclic ?? false;
    return {
      row,
      meta,
      states,
      conditional,
      cyclic,
      // One that was already there doesn't hold up changes to the others.
      blocked:
        !isUnchanged(row) &&
        (!meta || cyclic || (conditional && !hasSDKWithPrerequisites)),
      malformed: getMalformedPrereqConditionError(row.condition),
    };
  });

  const setRow = (i: number, row: FeaturePrerequisite) =>
    setRows(rows.map((r, j) => (j === i ? row : r)));

  const missingFeature = rows.some((row) => !row.id);

  return (
    <ModalStandard
      trackingEventModalType="manage-prerequisites"
      open={true}
      close={close}
      size="lg"
      header={prerequisitesActionLabel(
        baseline.length + removedFrom(live, baseline).length,
      )}
      cta="Save"
      ctaEnabled={
        !conflict &&
        !missingFeature &&
        !isEqual(rows, baseline) &&
        !details.some((d) => d.blocked)
      }
      ctaDisabledReason={
        conflict
          ? "Load the draft's list to continue"
          : missingFeature
            ? "Select a feature for each prerequisite"
            : undefined
      }
      submit={async () => {
        let stale = false;
        const res = await apiCall<{ draftVersion: number }>(
          `/feature/${feature.id}/prerequisites`,
          {
            method: "PUT",
            body: JSON.stringify({
              prerequisites: rows,
              baseline,
              ...(mode === "existing"
                ? { targetDraftVersion: selectedDraft }
                : { forceNewDraft: true }),
            }),
          },
          (responseData) => {
            if (responseData?.status === 409) {
              stale = true;
              setConflict(responseData.conflict.current.prerequisites);
            }
          },
        ).catch((e) => {
          // The conflict callout says it, with the way out.
          throw stale ? new StopSubmit() : e;
        });
        const entity_id_hash = entityTrackingHash(feature.id);
        rows.forEach((row, prerequisiteIndex) => {
          if (isUnchanged(row)) return;
          track("Save Prerequisite", {
            entity_id_hash,
            source: baseline.some((p) => p.id === row.id) ? "edit" : "add",
            prerequisiteIndex,
          });
        });
        baseline.forEach((p, prerequisiteIndex) => {
          if (rows.some((row) => row.id === p.id)) return;
          track("Delete Prerequisite", { entity_id_hash, prerequisiteIndex });
        });
        await mutate();
        setVersion(res.draftVersion);
      }}
    >
      <DraftSelectorForChanges
        feature={feature}
        revisionList={revisionList}
        mode={mode}
        setMode={(m) => {
          setMode(m);
          setConflict(null);
        }}
        selectedDraft={selectedDraft}
        setSelectedDraft={(v) => {
          setSelectedDraft(v);
          setConflict(null);
        }}
        canAutoPublish={false}
        gatedEnvSet={gatedEnvSet}
      />
      {conflict && (
        <Box mb="5">
          <ConflictShell
            resolved={false}
            message={
              <Text>
                The draft you&apos;re saving to has different prerequisites than
                the ones you started from. Loading them discards your edits
                here.
              </Text>
            }
            choices={
              <Button
                size="sm"
                onClick={() => {
                  setBaseline(conflict);
                  setRows(startingRows(conflict));
                  setConflict(null);
                }}
              >
                Load its prerequisites
              </Button>
            }
          />
        </Box>
      )}

      <Flex direction="column" gap="4">
        <Text as="div">
          Every prerequisite must evaluate to{" "}
          <ValueDisplay value={"true"} type="boolean" /> for this feature to be
          enabled.{" "}
          <Tooltip
            body={
              <>
                Only <strong>boolean</strong> features may be used as top-level
                prerequisites. To implement prerequisites using non-boolean
                features or non-standard targeting rules, you may add
                prerequisite targeting to a feature rule.
              </>
            }
          />
        </Text>

        {details.map(
          (
            { row, meta, states, conditional, cyclic, malformed, blocked },
            i,
          ) => (
            <Fragment key={`${i}-${row.id}`}>
              {i > 0 ? <Separator size="4" /> : null}
              <Flex direction="column" gap="2">
                <ConditionRow
                  widthMode="stacked"
                  attributeSlot={
                    <PrerequisiteFeatureSelector
                      value={row.id}
                      onChange={(id) =>
                        setRow(i, {
                          id,
                          condition: getDefaultPrerequisiteCondition({
                            valueType: "boolean",
                          }),
                        })
                      }
                      featureOptions={featureOptions.filter(
                        (o) =>
                          o.value === row.id ||
                          (!o.archived &&
                            !rows.some((other) => other.id === o.value)),
                      )}
                      featureProject={featureProject}
                      environments={envs}
                      hasSDKWithPrerequisites={hasSDKWithPrerequisites}
                    />
                  }
                  removeSlot={
                    <RadixTooltip content="Remove prerequisite">
                      <IconButton
                        type="button"
                        color="gray"
                        variant="ghost"
                        radius="full"
                        size="1"
                        aria-label="Remove prerequisite"
                        onClick={() => setRows(rows.filter((_, j) => j !== i))}
                      >
                        <PiXBold size={16} />
                      </IconButton>
                    </RadixTooltip>
                  }
                  error={
                    row.id && !meta && !featuresLoading ? (
                      <>
                        <code>{row.id}</code> doesn&apos;t exist, or you
                        can&apos;t view it
                      </>
                    ) : cyclic ? (
                      <>
                        <code>{row.id}</code> creates a circular dependency.
                        {blocked ? " Select a different feature." : null}
                      </>
                    ) : undefined
                  }
                />
                {malformed ? (
                  <Callout status="error" size="sm">
                    Invalid condition: {malformed}.{" "}
                    <Link
                      onClick={() =>
                        setRow(i, {
                          id: row.id,
                          condition: getDefaultPrerequisiteCondition({
                            valueType: "boolean",
                          }),
                        })
                      }
                    >
                      Replace with the default
                    </Link>
                  </Callout>
                ) : null}
                {meta?.project &&
                !entityTargetsProject(meta, featureProject) ? (
                  <Callout
                    status="warning"
                    size="sm"
                    dismissible={true}
                    id="prerequisite-project-mismatch--modal"
                  >
                    Project mismatch. Prerequisite evaluation may fail for SDK
                    Connections with non-overlapping project scope.
                  </Callout>
                ) : null}
                {meta && meta.defaultValue !== undefined ? (
                  <PrerequisiteStatesTable
                    parentFeature={meta}
                    prereqStates={states}
                    environments={envs}
                    loading={statesLoading}
                  />
                ) : null}
                {conditional ? (
                  <PrerequisiteAlerts
                    project={featureProject}
                    environments={envs}
                    size="small"
                    mb="0"
                  />
                ) : null}
              </Flex>
            </Fragment>
          ),
        )}

        {removed.length ? (
          <>
            {rows.length ? <Separator size="4" /> : null}
            <Flex direction="column" gap="2">
              {removed.map(({ id }) => (
                <Flex key={id} align="center" gap="2" minWidth="0">
                  <Text color="text-low" truncate>
                    {id}
                  </Text>
                  <DraftChangeMark change="removed" spelled />
                  <Box ml="auto" flexShrink="0">
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`Undo removing ${id}`}
                      onClick={() =>
                        setRows(
                          restore(
                            rows,
                            id,
                            baseline.some((p) => p.id === id) ? baseline : live,
                          ),
                        )
                      }
                    >
                      Undo
                    </Button>
                  </Box>
                </Flex>
              ))}
            </Flex>
          </>
        ) : null}

        {hasCommercialFeature("prerequisites") ? (
          <Box>
            <AddConditionButton onClick={() => setRows([...rows, BLANK])}>
              Add prerequisite
            </AddConditionButton>
          </Box>
        ) : null}
      </Flex>
    </ModalStandard>
  );
}
