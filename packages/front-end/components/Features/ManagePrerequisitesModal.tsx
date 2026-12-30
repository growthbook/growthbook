import { FeatureInterface, FeaturePrerequisite } from "shared/types/feature";
import { Fragment, useMemo, useState } from "react";
import isEqual from "lodash/isEqual";
import {
  entityTargetsProject,
  filterEnvironmentsByFeature,
  getMalformedPrereqConditionError,
} from "shared/util";
import { getConnectionsSDKCapabilities } from "shared/sdk-versioning";
import { Box, Flex, IconButton, VisuallyHidden } from "@radix-ui/themes";
import { PiArrowCounterClockwise, PiX } from "react-icons/pi";
import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";
import { PrerequisiteStatesCols } from "@/components/Features/PrerequisiteStatesCols";
import {
  addPrerequisite,
  buildPrerequisiteRows,
  PrerequisiteEdits,
  setPrerequisiteRemoved,
} from "@/components/Features/prerequisiteRows";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { getPrerequisites, useEnvironments } from "@/services/features";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import track, { entityTrackingHash } from "@/services/track";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import useSDKConnections from "@/hooks/useSDKConnections";
import PrerequisiteFeatureSelector from "@/components/Features/PrerequisiteFeatureSelector";
import PrerequisiteAlerts from "@/components/Features/PrerequisiteAlerts";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import LoadingSpinner from "@/components/LoadingSpinner";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import PremiumCallout from "@/ui/PremiumCallout";
import { useBatchPrerequisiteStates } from "@/hooks/usePrerequisiteStates";
import DraftSelectorForChanges, {
  DraftMode,
} from "@/components/Features/DraftSelectorForChanges";
import { DraftChangeMark } from "@/components/Features/DraftChangesPopover";
import { useDefaultDraft } from "@/hooks/useDefaultDraft";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";

export function prerequisitesActionLabel(count: number): string {
  if (!count) return "Add prerequisite";
  return count === 1 ? "Manage prerequisite" : "Manage prerequisites";
}

export default function ManagePrerequisitesModal({
  close,
  feature,
  published,
  revisionList,
  gatedEnvSet,
  mutate,
  setVersion,
}: {
  close: () => void;
  feature: FeatureInterface;
  published: FeaturePrerequisite[];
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

  const [edits, setEdits] = useState<PrerequisiteEdits>({});
  const [header] = useState(() =>
    prerequisitesActionLabel(
      buildPrerequisiteRows(getPrerequisites(feature), published, {}).length,
    ),
  );

  const defaultDraft = useDefaultDraft(revisionList);
  const [mode, setMode] = useState<DraftMode>(
    defaultDraft !== null ? "existing" : "new",
  );
  const [selectedDraft, setSelectedDraft] = useState<number | null>(
    defaultDraft,
  );
  const targetVersion = mode === "existing" ? selectedDraft : null;
  const targetRevisions = useFeatureRevisions(feature.id, [targetVersion]);
  const targetDraft = targetRevisions.get(targetVersion);
  const targetUnavailable =
    targetVersion !== null && targetRevisions.isUnavailable(targetVersion);
  // What the server had when a save was refused because the list had changed.
  const [refusal, setRefusal] = useState<{
    targetVersion: number | null;
    current: FeaturePrerequisite[];
  } | null>(null);
  const refused = refusal?.targetVersion === targetVersion ? refusal : null;
  const baseline =
    refused?.current ??
    (targetVersion === null
      ? published
      : targetDraft
        ? (targetDraft.prerequisites ?? published)
        : null);
  const rows = baseline
    ? buildPrerequisiteRows(baseline, published, edits)
    : [];
  const keptRows = rows.filter((row) => !row.removed);
  const prerequisites = keptRows.map((row) => row.prerequisite);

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
          evaluated: target?.state === "deterministic" ? target : undefined,
        },
        project: f.project || "",
        projectName: f.project ? projectNames.get(f.project) : null,
        valueType: f.valueType,
        configBackingKey: f.configBackingKey,
        defaultValue: f.defaultValue,
        tags: f.tags,
        description: f.description,
        states,
      };
    })
    .sort((a, b) => Number(a.meta.disabled) - Number(b.meta.disabled));

  const isUnchanged = (row: FeaturePrerequisite) =>
    !!baseline?.some((p) => isEqual(p, row));
  const details = keptRows.map(({ key, prerequisite: row }) => {
    const meta = featureNames.find((f) => f.id === row.id);
    const states = batchStates?.[row.id]?.states ?? null;
    const conditional = Object.values(states ?? {}).some(
      (s) => s.state === "conditional",
    );
    const cyclic = batchStates?.[row.id]?.wouldBeCyclic ?? false;
    const archived = !!meta?.archived && !isUnchanged(row);
    return {
      key,
      row,
      missing: !meta && !featuresLoading,
      archived,
      conditional,
      cyclic,
      // One that was already there doesn't hold up changes to the others.
      blocked:
        !isUnchanged(row) &&
        (!meta ||
          archived ||
          cyclic ||
          (conditional && !hasSDKWithPrerequisites)),
      malformed: getMalformedPrereqConditionError(row.condition),
      mismatched:
        !!meta?.project && !entityTargetsProject(meta, featureProject),
    };
  });
  const mismatched = details.filter((d) => d.mismatched).map((d) => d.row.id);
  const conditional = details.filter((d) => d.conditional).map((d) => d.row.id);
  const blocked = details.filter((d) => d.blocked).map((d) => d.row.id);

  return (
    <ModalStandard
      trackingEventModalType="manage-prerequisites"
      open={true}
      close={close}
      size="lg"
      header={header}
      cta="Save"
      ctaEnabled={
        !!baseline && !isEqual(prerequisites, baseline) && !blocked.length
      }
      ctaDisabledReason={
        blocked.length && !featuresLoading
          ? `Remove ${blocked.join(", ")} to save`
          : undefined
      }
      submit={async () => {
        if (!baseline) return;
        let stale = false;
        const res = await apiCall<{ draftVersion: number }>(
          `/feature/${feature.id}/prerequisites`,
          {
            method: "PUT",
            body: JSON.stringify({
              prerequisites,
              baseline,
              ...(targetVersion !== null
                ? { targetDraftVersion: targetVersion }
                : { forceNewDraft: true }),
            }),
          },
          (responseData) => {
            if (responseData?.status === 409) {
              stale = true;
              setRefusal({
                targetVersion,
                current: responseData.conflict.current.prerequisites,
              });
            }
          },
        ).catch((e) => {
          throw stale ? new StopSubmit() : e;
        });
        const entity_id_hash = entityTrackingHash(feature.id);
        prerequisites.forEach((row, prerequisiteIndex) => {
          if (isUnchanged(row)) return;
          track("Save Prerequisite", {
            entity_id_hash,
            source: baseline.some((p) => p.id === row.id) ? "edit" : "add",
            prerequisiteIndex,
          });
        });
        baseline.forEach((p, prerequisiteIndex) => {
          if (prerequisites.some((row) => row.id === p.id)) return;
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
        setMode={setMode}
        selectedDraft={selectedDraft}
        setSelectedDraft={setSelectedDraft}
        canAutoPublish={false}
        gatedEnvSet={gatedEnvSet}
      />
      <Flex direction="column" gap="5">
        <Text as="div" color="text-mid">
          <LabelWithHelp
            label={
              <span>
                Every prerequisite must evaluate to{" "}
                <Text mono weight="semibold">
                  true
                </Text>{" "}
                for this Feature Flag to be enabled.
              </span>
            }
            help={
              <>
                Only <strong>boolean</strong> Feature Flags work here. For other
                types, add prerequisite targeting to a rule.
              </>
            }
          />
        </Text>

        {refused ? (
          <Callout status="warning" size="sm">
            These prerequisites changed since you opened this. Your edits are
            now applied to the latest list. Check it, then save again.
          </Callout>
        ) : null}
        {targetVersion !== null && targetUnavailable && !baseline ? (
          <Callout status="error" size="sm">
            Couldn&apos;t load the draft&apos;s prerequisites.{" "}
            <Link onClick={() => targetRevisions.retry([targetVersion])}>
              Try again
            </Link>
          </Callout>
        ) : !baseline ? (
          <LoadingSpinner />
        ) : null}

        {rows.length ? (
          <Table
            variant="list"
            stickyHeader={false}
            roundedCorners
            layout="fixed"
          >
            <TableHeader>
              <TableRow>
                <TableColumnHeader width="40%">Prerequisite</TableColumnHeader>
                <TableColumnHeader>Current state</TableColumnHeader>
                <TableColumnHeader width="44px">
                  <VisuallyHidden>Remove or restore</VisuallyHidden>
                </TableColumnHeader>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const { id } = row.prerequisite;
                const action = row.removed ? "Undo removal" : "Remove";
                return (
                  <TableRow key={row.key}>
                    <TableCell>
                      <Flex align="center" wrap="wrap" gapX="2" minWidth="0">
                        <Box minWidth="0" maxWidth="100%">
                          <TruncatedText
                            text={id}
                            weight="medium"
                            color={row.removed ? "text-low" : "text-high"}
                          />
                        </Box>
                        {row.change ? (
                          <DraftChangeMark change={row.change} spelled />
                        ) : null}
                      </Flex>
                    </TableCell>
                    <TableCell>
                      {row.removed ? null : (
                        <Flex wrap="wrap" gapX="4" gapY="1" minWidth="0">
                          <PrerequisiteStatesCols
                            prereqStates={batchStates?.[id]?.states}
                            envs={envs}
                            loading={statesLoading}
                            compact
                            named
                          />
                        </Flex>
                      )}
                    </TableCell>
                    <TableCell>
                      <Flex align="center" justify="center" m="-1">
                        <Tooltip content={action}>
                          <IconButton
                            type="button"
                            variant="ghost"
                            color="gray"
                            size="2"
                            // Ghost buttons pull in their padding, which
                            // throws off the row's centering.
                            m="0"
                            aria-label={`${action}: ${id}`}
                            onClick={() =>
                              setEdits(
                                setPrerequisiteRemoved(
                                  edits,
                                  row,
                                  !row.removed,
                                ),
                              )
                            }
                          >
                            {row.removed ? (
                              <PiArrowCounterClockwise size={16} />
                            ) : (
                              <PiX size={16} />
                            )}
                          </IconButton>
                        </Tooltip>
                      </Flex>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}

        {details.map(({ key, row, missing, archived, cyclic, malformed }) => (
          <Fragment key={key}>
            {missing || archived || cyclic ? (
              <Callout status="error" size="sm">
                <strong>{row.id}</strong>{" "}
                {missing
                  ? "doesn't exist, or you can't view it."
                  : archived
                    ? "is archived, so it can't be added."
                    : "creates a circular dependency."}
              </Callout>
            ) : null}
            {malformed ? (
              <Callout status="error" size="sm">
                <strong>{row.id}</strong> has an invalid condition: {malformed}.{" "}
                <Link
                  onClick={() =>
                    setEdits({
                      ...edits,
                      [key]: {
                        id: row.id,
                        removed: false,
                        resetCondition: true,
                      },
                    })
                  }
                >
                  Replace with the default
                </Link>
              </Callout>
            ) : null}
          </Fragment>
        ))}
        {mismatched.length ? (
          <Callout
            status="warning"
            size="sm"
            dismissible={true}
            id="prerequisite-project-mismatch--modal"
          >
            Project mismatch: <strong>{mismatched.join(", ")}</strong>.
            Prerequisite evaluation may fail for SDK Connections with
            non-overlapping Project scope.
          </Callout>
        ) : null}
        {conditional.length ? (
          <PrerequisiteAlerts
            prerequisiteIds={conditional}
            project={featureProject}
            environments={envs}
            size="small"
            mb="0"
          />
        ) : null}

        {!hasCommercialFeature("prerequisites") ? (
          <PremiumCallout
            commercialFeature="prerequisites"
            id="manage-prerequisites"
            size="sm"
          >
            Adding prerequisites needs an upgrade. You can still remove these or
            undo a removal.
          </PremiumCallout>
        ) : baseline ? (
          <Box>
            <PrerequisiteFeatureSelector
              label={rows.length ? "Add prerequisite" : "Feature Flag"}
              value=""
              onChange={(id) => setEdits(addPrerequisite(edits, rows, id))}
              featureOptions={featureOptions.filter(
                (o) =>
                  !o.archived && !prerequisites.some((p) => p.id === o.value),
              )}
              featureProject={featureProject}
              environments={envs}
              hasSDKWithPrerequisites={hasSDKWithPrerequisites}
            />
          </Box>
        ) : null}
      </Flex>
    </ModalStandard>
  );
}
