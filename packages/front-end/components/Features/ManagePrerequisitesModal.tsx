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
  Tooltip as RadixTooltip,
  VisuallyHidden,
} from "@radix-ui/themes";
import { PiArrowCounterClockwise, PiX } from "react-icons/pi";
import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";
import { PrerequisiteStatesCols } from "@/components/Features/PrerequisiteStatesCols";
import { ClampedName } from "@/components/Features/EnvironmentStatusCards";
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
import Tooltip from "@/components/Tooltip/Tooltip";
import useSDKConnections from "@/hooks/useSDKConnections";
import PrerequisiteFeatureSelector from "@/components/Features/PrerequisiteFeatureSelector";
import PrerequisiteAlerts from "@/components/Features/PrerequisiteAlerts";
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

const DEFAULT_CONDITION = getDefaultPrerequisiteCondition({
  valueType: "boolean",
});

type Row = { prerequisite: FeaturePrerequisite; removed: boolean };

const kept = (rows: Row[]) =>
  rows.filter((row) => !row.removed).map((row) => row.prerequisite);

// The list being edited, with the published ones it removes in the places
// they'd go back to.
function rowsOf(list: FeaturePrerequisite[], live: FeaturePrerequisite[]) {
  const rows: Row[] = list.map((prerequisite) => ({
    prerequisite,
    removed: false,
  }));
  live.forEach((prerequisite, i) => {
    if (rows.some((row) => row.prerequisite.id === prerequisite.id)) return;
    const ahead = live.slice(0, i).map((p) => p.id);
    const at =
      rows.findLastIndex((row) => ahead.includes(row.prerequisite.id)) + 1;
    rows.splice(at, 0, { prerequisite, removed: true });
  });
  return rows;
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
  // The published ones, to mark what's added, edited and removed against.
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
  const [rows, setRows] = useState(() => rowsOf(baseline, live));
  const prerequisites = kept(rows);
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
        tags: f.tags,
        description: f.description,
        states,
      };
    })
    .sort((a, b) => Number(a.meta.disabled) - Number(b.meta.disabled));

  const isUnchanged = (row: FeaturePrerequisite) =>
    baseline.some((p) => isEqual(p, row));
  const details = prerequisites.map((row) => {
    const meta = featureNames.find((f) => f.id === row.id);
    const states = batchStates?.[row.id]?.states ?? null;
    const conditional = Object.values(states ?? {}).some(
      (s) => s.state === "conditional",
    );
    const cyclic = batchStates?.[row.id]?.wouldBeCyclic ?? false;
    return {
      row,
      missing: !meta && !featuresLoading,
      conditional,
      cyclic,
      // One that was already there doesn't hold up changes to the others.
      blocked:
        !isUnchanged(row) &&
        (!meta || cyclic || (conditional && !hasSDKWithPrerequisites)),
      malformed: getMalformedPrereqConditionError(row.condition),
      mismatched:
        !!meta?.project && !entityTargetsProject(meta, featureProject),
    };
  });
  const mismatched = details.filter((d) => d.mismatched).map((d) => d.row.id);

  const changeOf = ({ prerequisite, removed }: Row) => {
    if (removed) return "removed";
    const published = live.find((p) => p.id === prerequisite.id);
    if (!published) return "added";
    return isEqual(published, prerequisite) ? null : "edited";
  };
  const setRemoved = (id: string, removed: boolean) =>
    setRows(
      rows.flatMap((row) => {
        if (row.prerequisite.id !== id) return [row];
        // Added here and never saved, it has nothing to go back to.
        const saved = [...baseline, ...live].some((p) => p.id === id);
        return removed && !saved ? [] : [{ ...row, removed }];
      }),
    );
  const add = (id: string) => {
    if (rows.some((row) => row.prerequisite.id === id)) {
      setRemoved(id, false);
      return;
    }
    setRows([
      ...rows,
      { prerequisite: { id, condition: DEFAULT_CONDITION }, removed: false },
    ]);
  };

  return (
    <ModalStandard
      trackingEventModalType="manage-prerequisites"
      open={true}
      close={close}
      size="lg"
      header={prerequisitesActionLabel(rowsOf(baseline, live).length)}
      cta="Save"
      ctaEnabled={
        !conflict &&
        !isEqual(prerequisites, baseline) &&
        !details.some((d) => d.blocked)
      }
      ctaDisabledReason={
        conflict ? "Load the draft's list to continue" : undefined
      }
      submit={async () => {
        let stale = false;
        const res = await apiCall<{ draftVersion: number }>(
          `/feature/${feature.id}/prerequisites`,
          {
            method: "PUT",
            body: JSON.stringify({
              prerequisites,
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
                  setRows(rowsOf(conflict, live));
                  setConflict(null);
                }}
              >
                Load its prerequisites
              </Button>
            }
          />
        </Box>
      )}

      <Flex direction="column" gap="5">
        <Text as="div" color="text-mid">
          Every prerequisite must evaluate to{" "}
          <Text mono weight="semibold">
            true
          </Text>{" "}
          for this feature to be enabled.{" "}
          <Tooltip
            body={
              <>
                Only <strong>boolean</strong> features work here. For other
                types, add prerequisite targeting to a rule.
              </>
            }
          />
        </Text>

        {rows.length ? (
          <Table
            variant="list"
            stickyHeader={false}
            roundedCorners
            layout="fixed"
          >
            <TableHeader>
              <TableRow>
                <TableColumnHeader width="45%">Prerequisite</TableColumnHeader>
                <TableColumnHeader>Current state</TableColumnHeader>
                <TableColumnHeader width="44px">
                  <VisuallyHidden>Remove or restore</VisuallyHidden>
                </TableColumnHeader>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const { id } = row.prerequisite;
                const change = changeOf(row);
                const action = row.removed ? "Undo removal" : "Remove";
                return (
                  <TableRow key={id}>
                    <TableCell>
                      <Flex align="center" wrap="wrap" gapX="2" minWidth="0">
                        <Box minWidth="0" maxWidth="100%">
                          <Text
                            as="div"
                            weight="medium"
                            color={row.removed ? "text-low" : "text-high"}
                          >
                            <ClampedName name={id} />
                          </Text>
                        </Box>
                        {change ? (
                          <DraftChangeMark change={change} spelled />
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
                            usePortal
                            named
                          />
                        </Flex>
                      )}
                    </TableCell>
                    <TableCell>
                      <Flex align="center" justify="center" m="-1">
                        <RadixTooltip content={action}>
                          <IconButton
                            type="button"
                            variant="ghost"
                            color="gray"
                            size="2"
                            // Ghost buttons pull in their padding, which
                            // throws off the row's centering.
                            m="0"
                            aria-label={`${action}: ${id}`}
                            onClick={() => setRemoved(id, !row.removed)}
                          >
                            {row.removed ? (
                              <PiArrowCounterClockwise size={16} />
                            ) : (
                              <PiX size={16} />
                            )}
                          </IconButton>
                        </RadixTooltip>
                      </Flex>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}

        {details.map(({ row, missing, cyclic, malformed }) => (
          <Fragment key={row.id}>
            {missing || cyclic ? (
              <Callout status="error" size="sm">
                <strong>{row.id}</strong>{" "}
                {missing
                  ? "doesn't exist, or you can't view it."
                  : "creates a circular dependency."}
              </Callout>
            ) : null}
            {malformed ? (
              <Callout status="error" size="sm">
                <strong>{row.id}</strong> has an invalid condition: {malformed}.{" "}
                <Link
                  onClick={() =>
                    setRows(
                      rows.map((r) =>
                        r.prerequisite.id === row.id
                          ? {
                              ...r,
                              prerequisite: {
                                id: row.id,
                                condition: DEFAULT_CONDITION,
                              },
                            }
                          : r,
                      ),
                    )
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
            non-overlapping project scope.
          </Callout>
        ) : null}
        {details.some((d) => d.conditional) ? (
          <PrerequisiteAlerts
            project={featureProject}
            environments={envs}
            size="small"
            mb="0"
          />
        ) : null}

        {hasCommercialFeature("prerequisites") ? (
          <Box>
            <PrerequisiteFeatureSelector
              label={rows.length ? "Add prerequisite" : "Feature"}
              value=""
              onChange={add}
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
