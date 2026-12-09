import { Fragment, useState } from "react";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import {
  countPrecomputedSqlDimensions,
  getColumnsWithValues,
} from "shared/experiments";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import { DimensionInterface } from "shared/types/dimension";
import {
  DataSourceInterfaceWithParams,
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
import { DimensionConfigRow } from "./dimensionConfigRows";

export type PrecomputeRow = DimensionConfigRow & {
  sourceLabel: string;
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

export function getQueriesWithValues(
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
  close,
}: {
  datasource: DataSourceInterfaceWithParams;
  rows: PrecomputeRow[];
  canEditExposureDimensions: boolean;
  hasPipeline: boolean;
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
    r.postStratificationExposureQueryIds.length > 0 && !r.precompute;
  const postStratified = rows.filter(isLocked);
  const editable = rows.filter((r) => !isLocked(r));
  const checked = (row: PrecomputeRow) =>
    draft[row.dimension] ?? row.precompute;
  // Without it, only the assignment queries with values pre-compute a column
  const hasIncrementalRefresh =
    hasPipeline && datasource.settings.pipelineSettings?.mode === "incremental";
  const sqlCounts = countPrecomputedSqlDimensions(
    rows.flatMap((r) =>
      r.sqlDimension
        ? [{ userIdType: r.sqlDimension.userIdType, precompute: checked(r) }]
        : [],
    ),
  );

  const disabledReason = (row: PrecomputeRow): string | null => {
    if (row.source === "exposureQuery") {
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
        return `${datasource.name} doesn't support Pipeline Mode, so its SQL dimensions can't be pre-computed.`;
      }
      if (!hasCommercialFeature("pipeline-mode")) {
        return "Pre-computing SQL dimensions needs Pipeline Mode, which your plan doesn't include.";
      }
      return "Turn on Pipeline Mode for this Data Source to pre-compute SQL dimensions.";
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
      return `Up to ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL dimensions on ${dimension.userIdType} can be pre-computed. Clear another one to pre-compute this one.`;
    }
    return null;
  };

  const changes = editable.filter(
    (r) => r.dimension in draft && draft[r.dimension] !== r.precompute,
  );
  const partlyPrecomputed = hasIncrementalRefresh
    ? []
    : changes.filter(
        (r) =>
          r.source === "exposureQuery" &&
          draft[r.dimension] &&
          getQueriesWithValues(r, datasource).length <
            r.exposureQueryIds.length,
      );

  return (
    <ModalStandard
      open
      size="lg"
      header="Edit Pre-Compute"
      subheader="Pre-computed dimensions run with every experiment update, so their results load instantly."
      trackingEventModalType="edit-dimension-precompute"
      ctaEnabled={changes.length > 0}
      close={close}
      submit={async () => {
        await apiCall(`/datasource/${datasource.id}/dimension-config`, {
          method: "PUT",
          body: JSON.stringify({
            dimensionSettings: changes.map((r) => ({
              dimension: r.dimension,
              precompute: draft[r.dimension],
            })),
          }),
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
                <TableColumnHeader>Source</TableColumnHeader>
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
                    <TableCell>{row.sourceLabel}</TableCell>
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
        {partlyPrecomputed.length > 0 && (
          <Callout status="warning">
            {partlyPrecomputed.map((r, i) => (
              <Fragment key={r.dimension}>
                {i > 0 && (i === partlyPrecomputed.length - 1 ? " and " : ", ")}
                <Text weight="semibold">{r.name}</Text>
              </Fragment>
            ))}{" "}
            will only be pre-computed in assignment queries with values
            {!datasource.properties?.supportsWritingTables ? (
              <>
                , since {datasource.name} doesn&apos;t support incremental
                refresh.
              </>
            ) : !hasCommercialFeature("pipeline-mode") ? (
              <>
                . Incremental refresh pre-computes{" "}
                {partlyPrecomputed.length === 1 ? "it" : "them"} in every
                assignment query, but your plan doesn&apos;t include it.
              </>
            ) : (
              <>
                , since {datasource.name} isn&apos;t on incremental refresh.
                Turn on incremental refresh to pre-compute{" "}
                {partlyPrecomputed.length === 1 ? "it" : "them"} in every
                assignment query.
              </>
            )}
          </Callout>
        )}
      </Flex>
    </ModalStandard>
  );
}
