import { Fragment, useState } from "react";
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
  getPrecomputeCoverage,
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

  // Post-stratified dimensions are always pre-computed. Until
  // post-stratification is managed on its own, the pre-compute flag also
  // turns it on and off, so only columns post-stratified without the flag
  // are locked here.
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
    if (dimension.managedBy) {
      return `This dimension is managed by ${dimension.managedBy === "config" ? "config.yml" : "the API"}.`;
    }
    if (!permissionsUtil.canUpdateDimension(dimension, dimension)) {
      return "You don't have permission to edit this dimension.";
    }
    if (checked(row)) return null;
    // Restoring a saved dimension needs no pipeline
    if (!row.precompute && !hasPipeline) {
      if (!datasource.properties?.supportsWritingTables) {
        return `${datasource.name} doesn't support Pipeline Mode, so its SQL Dimensions can't be pre-computed.`;
      }
      if (!hasCommercialFeature("pipeline-mode")) {
        return "Pre-computing SQL Dimensions needs Pipeline Mode, which your plan doesn't include.";
      }
      return "Turn on Pipeline Mode for this Data Source to pre-compute SQL Dimensions.";
    }
    // The server only counts the cap when a save turns a dimension on, so a
    // saved one can be restored unless an unsaved one took its place.
    const turnsOnAnother = rows.some(
      (r) =>
        r.sqlDimension?.userIdType === dimension.userIdType &&
        !r.precompute &&
        checked(r),
    );
    if (
      (sqlCounts.get(dimension.userIdType) ?? 0) >=
        MAX_PRECOMPUTED_UNIT_DIMENSIONS &&
      (!row.precompute || turnsOnAnother)
    ) {
      return `Up to ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL Dimensions on ${dimension.userIdType} can be pre-computed. Clear another one to pre-compute this one.`;
    }
    return null;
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
  const separateQueries = getSeparateQueries({
    settings: datasource.settings,
    rows,
    dimensionSettings,
    changed: changes.map((r) => r.dimension),
    turnedOnSql: changes.filter((r) => r.sqlDimension && draft[r.dimension]),
    hasIncrementalRefresh,
  });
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
      close={close}
      submit={async () => {
        await apiCall(`/datasource/${datasource.id}/dimension-config`, {
          method: "PUT",
          body: JSON.stringify({ dimensionSettings }),
        });
        await mutateDefinitions();
      }}
    >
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
                <TableColumnHeader style={{ width: 44 }}>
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
            items={separateQueries}
            queryName={queryName}
          />
        )}
        {stopsPostStratification.length > 0 && (
          <Callout status="warning">
            Turning off pre-compute for{" "}
            {stopsPostStratification.map((r, i) => (
              <Fragment key={r.dimension}>
                {i > 0 &&
                  (i === stopsPostStratification.length - 1 ? " and " : ", ")}
                <Text weight="semibold">{r.name}</Text>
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
          <Callout status="warning">
            {partlyPrecomputed.map((r, i) => (
              <Fragment key={r.dimension}>
                {i > 0 && (i === partlyPrecomputed.length - 1 ? " and " : ", ")}
                <Text weight="semibold">{r.name}</Text>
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

type SeparateQuery = {
  row: DimensionConfigRow;
  queryIds: string[];
  confirmOnly: boolean;
};

// On incremental refresh, a pre-computed dimension that isn't post-stratified
// runs as its own warehouse query on every experiment update. Only what the
// save adds is listed.
export function getSeparateQueries({
  settings,
  rows,
  dimensionSettings,
  changed,
  turnedOnSql,
  hasIncrementalRefresh,
}: {
  settings: DataSourceSettings;
  rows: DimensionConfigRow[];
  dimensionSettings: { dimension: string; precompute: boolean }[];
  // Dimensions the user changed; any other listed one is only picked up
  // because saving confirms the settings
  changed: string[];
  turnedOnSql: DimensionConfigRow[];
  hasIncrementalRefresh: boolean;
}): SeparateQuery[] {
  if (!hasIncrementalRefresh) return [];
  const exposureSettings = dimensionSettings.filter((s) =>
    rows.some((r) => r.dimension === s.dimension && r.type === "exposure"),
  );
  const after = exposureSettings.length
    ? applyDimensionConfigChanges(settings, exposureSettings).settings
    : settings;
  const separate = (
    current: DataSourceSettings,
    dimension: string,
  ): string[] => {
    const row = getDimensionConfigRows({
      settings: current,
      dimensions: [],
    }).find((r) => r.dimension === dimension);
    if (!row?.precompute) return [];
    return getPrecomputeCoverage({
      row,
      settings: current,
      hasIncrementalRefresh,
    }).precomputed.filter(
      (id) => !row.postStratifiedExposureQueryIds.includes(id),
    );
  };
  const exposure = rows
    .filter((r) => r.type === "exposure")
    .flatMap((row) => {
      const before = separate(settings, row.dimension);
      const queryIds = separate(after, row.dimension).filter(
        (id) => !before.includes(id),
      );
      if (!queryIds.length) return [];
      // Naming the queries only helps when some of them are left out
      return [
        {
          row,
          queryIds: row.exposureQueryIds.every((id) => queryIds.includes(id))
            ? []
            : queryIds,
          confirmOnly: !changed.includes(row.dimension),
        },
      ];
    });
  return [
    ...exposure,
    ...turnedOnSql.map((row) => ({ row, queryIds: [], confirmOnly: false })),
  ];
}

export function SeparateQueriesWarning({
  items,
  queryName,
}: {
  items: SeparateQuery[];
  queryName: (id: string) => string;
}) {
  const list = (shown: SeparateQuery[], inQueries: boolean) =>
    shown.map(({ row, queryIds }, i) => (
      <Fragment key={row.dimension}>
        {i > 0 && (i === shown.length - 1 ? " and " : ", ")}
        <Text weight="semibold">{row.name}</Text>
        {queryIds.length > 0 &&
          (inQueries
            ? ` in ${queryIds.map(queryName).join(", ")}`
            : ` (${queryIds.map(queryName).join(", ")})`)}
      </Fragment>
    ));
  const fromConfirm = items.filter((item) => item.confirmOnly);
  const one = items.length === 1;
  const cost = `${one ? "a separate query" : "separate queries"} on every experiment update, which may add to your warehouse costs.`;
  return (
    <Callout status="warning">
      {fromConfirm.length > 0 && (
        <>
          Saving pre-computes {list(fromConfirm, true)}, where{" "}
          {fromConfirm.length === 1 ? "it's" : "they're"} currently
          skipped.{" "}
        </>
      )}
      {fromConfirm.length === items.length ? (
        <>
          {one ? "It" : "They"} will run {cost}
        </>
      ) : (
        <>
          Pre-computing {list(items, false)} will run {cost}
        </>
      )}
    </Callout>
  );
}
