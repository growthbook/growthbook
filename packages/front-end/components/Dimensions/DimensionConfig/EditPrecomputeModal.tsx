import { Fragment, useRef, useState } from "react";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import {
  applyDimensionConfigChanges,
  countPrecomputedSqlDimensions,
  getColumnsWithValues,
} from "shared/experiments";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import { DimensionInterface } from "shared/types/dimension";
import {
  DataSourceInterfaceWithParams,
  DataSourceSettings,
  ExposureQuery,
} from "shared/types/datasource";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Frame from "@/ui/Frame";
import Checkbox from "@/ui/Checkbox";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import IdentifierTypeBadges from "./IdentifierTypeBadges";
import {
  DimensionConfigRow,
  getDimensionConfigRows,
  getSeparateExposureQueryIds,
} from "./dimensionConfigRows";

export type PrecomputeRow = DimensionConfigRow & {
  typeLabel: string;
  sqlDimension: DimensionInterface | null;
};

export function getExposureDimensionPrecomputeDisabledReason({
  row,
  checked,
  datasource,
  canEditExposureDimensions,
  canUpdateExposureQuery,
  hasPipeline,
  hasPipelineFeature,
}: {
  row: Pick<
    DimensionConfigRow,
    "name" | "dimension" | "exposureQueryIds" | "precompute"
  >;
  // Whether it's pre-computed in the draft
  checked: boolean;
  datasource: DataSourceInterfaceWithParams;
  canEditExposureDimensions: boolean;
  canUpdateExposureQuery: (
    query: ExposureQuery,
    datasource: DataSourceInterfaceWithParams,
  ) => boolean;
  hasPipeline: boolean;
  hasPipelineFeature: boolean;
}): string | null {
  if (!canEditExposureDimensions) {
    return "You don't have permission to edit this Data Source's settings.";
  }
  const exposureQueries = datasource.settings.queries?.exposure ?? [];
  // The queries whose post-stratification the save would change
  const queries = exposureQueries.filter(
    (q) =>
      getColumnsWithValues(q).has(row.name) ||
      q.postStratificationDimensions?.includes(row.dimension),
  );
  if (!queries.every((q) => canUpdateExposureQuery(q, datasource))) {
    return "You don't have permission to edit every assignment query that uses this dimension.";
  }
  // Without incremental refresh, only the assignment queries with values
  // pre-compute a column
  const hasIncrementalRefresh =
    hasPipeline && datasource.settings.pipelineSettings?.mode === "incremental";
  if (
    checked ||
    row.precompute ||
    hasIncrementalRefresh ||
    getQueriesWithValues(row, datasource).length
  ) {
    return null;
  }
  if (!datasource.properties?.supportsWritingTables) {
    return `${datasource.name} doesn't support incremental refresh, so dimensions without values can't be pre-computed.`;
  }
  if (!hasPipelineFeature) {
    return "Pre-computing dimensions without values needs incremental refresh, which your plan doesn't include.";
  }
  return "Turn on incremental refresh for this Data Source to pre-compute dimensions without values.";
}

export function getManagedDimensionReason({
  managedBy,
}: Pick<DimensionInterface, "managedBy">): string | null {
  return managedBy
    ? `This dimension is managed by ${managedBy === "config" ? "config.yml" : "the API"}.`
    : null;
}

export function getSqlDimensionPrecomputeDisabledReason({
  dimension,
  checked,
  datasource,
  canUpdateDimension,
  hasPipeline,
  hasPipelineFeature,
  precomputedOnType,
  turnsOnAnotherOfType,
}: {
  dimension: DimensionInterface;
  checked: boolean;
  datasource: DataSourceInterfaceWithParams;
  canUpdateDimension: boolean;
  hasPipeline: boolean;
  hasPipelineFeature: boolean;
  precomputedOnType: number;
  turnsOnAnotherOfType: boolean;
}): string | null {
  const managedReason = getManagedDimensionReason(dimension);
  if (managedReason) return managedReason;
  if (!canUpdateDimension) {
    return "You don't have permission to edit this dimension.";
  }
  if (checked) return null;
  // Restoring a saved dimension needs no pipeline
  if (!dimension.precompute && !hasPipeline) {
    if (!datasource.properties?.supportsWritingTables) {
      return `${datasource.name} doesn't support Pipeline Mode, so its SQL Dimensions can't be pre-computed.`;
    }
    if (!hasPipelineFeature) {
      return "Pre-computing SQL Dimensions needs Pipeline Mode, which your plan doesn't include.";
    }
    return "Turn on Pipeline Mode for this Data Source to pre-compute SQL Dimensions.";
  }
  // The server only counts the cap when a save turns a dimension on
  if (
    precomputedOnType >= MAX_PRECOMPUTED_UNIT_DIMENSIONS &&
    (!dimension.precompute || turnsOnAnotherOfType)
  ) {
    return `Up to ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL Dimensions on ${dimension.userIdType} can be pre-computed. Clear another one to pre-compute this one.`;
  }
  return null;
}

function getQueriesWithValues(
  row: Pick<DimensionConfigRow, "name" | "exposureQueryIds">,
  datasource: DataSourceInterfaceWithParams,
): ExposureQuery[] {
  return (datasource.settings.queries?.exposure ?? []).filter(
    (q) =>
      row.exposureQueryIds.includes(q.id) &&
      getColumnsWithValues(q).has(row.name),
  );
}

export default function EditPrecomputeModal({
  datasource,
  rows,
  canEditExposureDimensions,
  hasPipeline,
  hasIncrementalRefresh,
  gainsOnConfirm,
  close,
}: {
  datasource: DataSourceInterfaceWithParams;
  rows: PrecomputeRow[];
  canEditExposureDimensions: boolean;
  hasPipeline: boolean;
  hasIncrementalRefresh: boolean;
  // Pre-computed columns that confirming the settings adds queries for
  gainsOnConfirm: string[];
  close: () => void;
}) {
  const { apiCall } = useAuth();
  const { mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { hasCommercialFeature } = useUser();
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [confirmingClose, setConfirmingClose] = useState(false);
  // Lets the modal close after a save without asking to discard
  const saved = useRef(false);

  // Post-stratified dimensions are pre-computed even without the flag
  const isLocked = (r: PrecomputeRow) =>
    r.postStratifiedExposureQueryIds.length > 0 && !r.precompute;
  const postStratified = rows.filter(isLocked);
  const editable = rows.filter((r) => !isLocked(r));
  const checked = (row: PrecomputeRow) =>
    draft[row.dimension] ?? row.precompute;
  const sqlCounts = countPrecomputedSqlDimensions(
    rows.flatMap((r) =>
      r.sqlDimension
        ? [{ userIdType: r.sqlDimension.userIdType, precompute: checked(r) }]
        : [],
    ),
  );

  const disabledReason = (row: PrecomputeRow): string | null => {
    if (row.type === "exposure") {
      return getExposureDimensionPrecomputeDisabledReason({
        row,
        checked: checked(row),
        datasource,
        canEditExposureDimensions,
        canUpdateExposureQuery: permissionsUtil.canUpdateExposureQuery,
        hasPipeline,
        hasPipelineFeature: hasCommercialFeature("pipeline-mode"),
      });
    }
    const dimension = row.sqlDimension;
    if (!dimension) return null;
    return getSqlDimensionPrecomputeDisabledReason({
      dimension,
      checked: checked(row),
      datasource,
      canUpdateDimension: permissionsUtil.canUpdateDimension(
        dimension,
        dimension,
      ),
      hasPipeline,
      hasPipelineFeature: hasCommercialFeature("pipeline-mode"),
      precomputedOnType: sqlCounts.get(dimension.userIdType) ?? 0,
      turnsOnAnotherOfType: rows.some(
        (r) =>
          r.sqlDimension?.userIdType === dimension.userIdType &&
          !r.precompute &&
          checked(r),
      ),
    });
  };

  const changes = editable.filter(
    (r) => r.dimension in draft && draft[r.dimension] !== r.precompute,
  );
  const confirmed = editable.filter(
    (r) => gainsOnConfirm.includes(r.dimension) && checked(r),
  );
  // Any exposure flag confirms the settings, even an unchanged one
  const dimensionSettings = [
    ...changes.map((r) => ({
      dimension: r.dimension,
      precompute: draft[r.dimension],
    })),
    ...confirmed
      .filter((r) => !changes.includes(r))
      .map((r) => ({ dimension: r.dimension, precompute: true })),
  ];
  const exposureSettings = dimensionSettings.filter((s) =>
    rows.some((r) => r.dimension === s.dimension && r.type === "exposure"),
  );
  const separateQueries = hasIncrementalRefresh
    ? getSeparateQueries({
        rows,
        after: exposureSettings.length
          ? applyDimensionConfigChanges(datasource.settings, exposureSettings)
              .settings
          : datasource.settings,
        checkedSql: rows.filter((r) => r.sqlDimension && checked(r)),
      })
    : [];
  const partlyPrecomputed = hasIncrementalRefresh
    ? []
    : changes.filter(
        (r) =>
          r.type === "exposure" &&
          draft[r.dimension] &&
          getQueriesWithValues(r, datasource).length <
            r.exposureQueryIds.length,
      );

  const stopsPostStratification = changes.filter(
    (r) =>
      r.type === "exposure" &&
      !draft[r.dimension] &&
      r.postStratifiedExposureQueryIds.length > 0,
  );
  const queryName = (id: string) =>
    datasource.settings.queries?.exposure?.find((q) => q.id === id)?.name ?? id;

  return (
    <ModalStandard
      open
      size="lg"
      header="Edit Pre-Compute"
      subheader="Pre-computed dimensions run with every experiment update, so their results load instantly."
      trackingEventModalType="edit-dimension-precompute"
      ctaEnabled={dimensionSettings.length > 0}
      close={() => {
        if (changes.length > 0 && !saved.current) setConfirmingClose(true);
        else close();
      }}
      submit={async () => {
        await apiCall(`/datasource/${datasource.id}/dimension-config`, {
          method: "PUT",
          body: JSON.stringify({ dimensionSettings }),
        });
        await mutateDefinitions();
        saved.current = true;
      }}
    >
      {confirmingClose && (
        <ConfirmDialog
          title="Discard your changes?"
          content="Your pre-compute changes haven't been saved."
          yesText="Discard"
          onConfirm={close}
          onCancel={() => setConfirmingClose(false)}
        />
      )}
      <Flex direction="column" gap="4">
        {postStratified.length > 0 && (
          <Frame px="3" py="3" mb="0">
            <Flex align="center" gap="2" wrap="wrap">
              <Text weight="semibold">
                <LabelWithHelp
                  label="Always pre-computed"
                  help="Used for post-stratification, which pre-computes them."
                />
              </Text>
              {postStratified.map((r) => (
                <Badge
                  key={r.dimension}
                  label={r.name}
                  color="gray"
                  variant="soft"
                  radius="small"
                />
              ))}
            </Flex>
          </Frame>
        )}

        {editable.length > 0 ? (
          <Table variant="list" stickyHeader={false} roundedCorners>
            <TableHeader>
              <TableRow>
                <TableColumnHeader width="44px">
                  <VisuallyHidden>Pre-compute</VisuallyHidden>
                </TableColumnHeader>
                <TableColumnHeader>Dimension</TableColumnHeader>
                <TableColumnHeader>Type</TableColumnHeader>
                <TableColumnHeader>Identifier types</TableColumnHeader>
              </TableRow>
            </TableHeader>
            <TableBody>
              {editable.map((row) => {
                const reason = disabledReason(row);
                return (
                  <TableRow key={row.dimension}>
                    <TableCell>
                      <Flex justify="center">
                        <Checkbox
                          value={checked(row)}
                          setValue={(v) =>
                            setDraft((current) => ({
                              ...current,
                              [row.dimension]: v,
                            }))
                          }
                          disabled={!!reason}
                          disabledMessage={reason ?? undefined}
                          label={
                            <VisuallyHidden>
                              Pre-compute {row.name}
                            </VisuallyHidden>
                          }
                        />
                      </Flex>
                    </TableCell>
                    <TableCell>
                      <TruncatedText
                        text={row.name}
                        color={reason ? "text-low" : undefined}
                        maxWidth={280}
                      />
                    </TableCell>
                    <TableCell>{row.typeLabel}</TableCell>
                    <TableCell>
                      <IdentifierTypeBadges types={row.identifierTypes} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <Text color="text-low">
            Every dimension on {datasource.name} is used for
            post-stratification.
          </Text>
        )}
        {separateQueries.length > 0 && (
          <SeparateQueriesWarning
            rows={separateQueries}
            savePrecomputesMore={confirmed.length > 0}
          />
        )}
        {stopsPostStratification.length > 0 && (
          <Callout status="warning" size="sm">
            Turning off pre-compute for{" "}
            {stopsPostStratification.map((r, i) => (
              <Fragment key={r.dimension}>
                {i > 0 &&
                  (i === stopsPostStratification.length - 1 ? " and " : ", ")}
                <Text size="sm" weight="semibold">
                  {r.name}
                </Text>
                {r.postStratifiedExposureQueryIds.length <
                  r.exposureQueryIds.length &&
                  ` (${r.postStratifiedExposureQueryIds.map(queryName).join(", ")})`}
              </Fragment>
            ))}{" "}
            also turns off{" "}
            {stopsPostStratification.length === 1 ? "its" : "their"}{" "}
            post-stratification, which may make results less precise.
          </Callout>
        )}
        {partlyPrecomputed.length > 0 && (
          <Callout status="warning" size="sm">
            {partlyPrecomputed.map((r, i) => (
              <Fragment key={r.dimension}>
                {i > 0 && (i === partlyPrecomputed.length - 1 ? " and " : ", ")}
                <Text size="sm" weight="semibold">
                  {r.name}
                </Text>
              </Fragment>
            ))}{" "}
            will only be pre-computed in assignment queries that have values for{" "}
            {partlyPrecomputed.length === 1 ? "it" : "them"}.{" "}
            {!datasource.properties?.supportsWritingTables
              ? `Add values to the other queries to pre-compute ${partlyPrecomputed.length === 1 ? "it" : "them"} there.`
              : !hasCommercialFeature("pipeline-mode")
                ? `Add values to the other queries to pre-compute ${partlyPrecomputed.length === 1 ? "it" : "them"} there, or upgrade to use incremental refresh.`
                : `Add values to the other queries or turn on incremental refresh to pre-compute ${partlyPrecomputed.length === 1 ? "it" : "them"} in every query.`}
          </Callout>
        )}
      </Flex>
    </ModalStandard>
  );
}

export function getSeparateQueries({
  rows,
  after,
  checkedSql,
}: {
  rows: DimensionConfigRow[];
  after: DataSourceSettings;
  checkedSql: DimensionConfigRow[];
}): DimensionConfigRow[] {
  const afterRows = getDimensionConfigRows({ settings: after, dimensions: [] });
  const exposure = rows.filter((row) => {
    const afterRow = afterRows.find((r) => r.dimension === row.dimension);
    return (
      !!afterRow && getSeparateExposureQueryIds(afterRow, after).length > 0
    );
  });
  return [...exposure, ...checkedSql];
}

export function SeparateQueriesWarning({
  rows,
  savePrecomputesMore,
}: {
  rows: DimensionConfigRow[];
  savePrecomputesMore: boolean;
}) {
  return (
    <Callout status="warning" size="sm">
      {savePrecomputesMore &&
        "Saving will pre-compute more dimensions as GrowthBook moves to a consolidated dimension update model. "}
      {rows.length === 1
        ? "Pre-computing the following dimension will run a separate query"
        : "Pre-computing the following dimensions will run separate queries"}{" "}
      on every experiment update, which may add to your warehouse costs:{" "}
      {rows.map((row, i) => (
        <Fragment key={row.dimension}>
          {i > 0 && (i === rows.length - 1 ? " and " : ", ")}
          <Text size="sm" weight="semibold">
            {row.name}
          </Text>
        </Fragment>
      ))}
      .
    </Callout>
  );
}
