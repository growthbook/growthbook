import { useState } from "react";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import { countPrecomputedSqlDimensions } from "shared/experiments";
import { MAX_PRECOMPUTED_UNIT_DIMENSIONS } from "shared/constants";
import { DimensionInterface } from "shared/types/dimension";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Badge from "@/ui/Badge";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import Tooltip from "@/ui/Tooltip";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { DimensionConfigRow } from "./dimensionConfigRows";

export type PrecomputeRow = DimensionConfigRow & {
  sourceLabel: string;
  sqlDimension: DimensionInterface | null;
};

export default function EditPrecomputeModal({
  datasource,
  rows,
  canEditColumns,
  hasPipeline,
  close,
}: {
  datasource: DataSourceInterfaceWithParams;
  rows: PrecomputeRow[];
  canEditColumns: boolean;
  hasPipeline: boolean;
  close: () => void;
}) {
  const { apiCall } = useAuth();
  const { mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [draft, setDraft] = useState<Record<string, boolean>>({});

  // Post-stratified dimensions are always pre-computed, and change with
  // post-stratification instead.
  const postStratified = rows.filter(
    (r) => r.postStratificationExposureQueryIds.length,
  );
  const editable = rows.filter(
    (r) => !r.postStratificationExposureQueryIds.length,
  );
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
    if (row.source === "exposureQuery") {
      return canEditColumns
        ? null
        : "You don't have permission to edit this Data Source's settings.";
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
    if (!hasPipeline) {
      return "Turn on Pipeline Mode for this Data Source to pre-compute SQL dimensions.";
    }
    if (
      (sqlCounts.get(dimension.userIdType) ?? 0) >=
      MAX_PRECOMPUTED_UNIT_DIMENSIONS
    ) {
      return `Only ${MAX_PRECOMPUTED_UNIT_DIMENSIONS} SQL dimensions on ${dimension.userIdType} can be pre-computed.`;
    }
    return null;
  };

  const changes = editable.filter(
    (r) => r.dimension in draft && draft[r.dimension] !== r.precompute,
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
          <Box
            p="3"
            style={{
              border: "1px solid var(--gray-a5)",
              borderRadius: "var(--radius-3)",
            }}
          >
            <Flex align="center" gap="2" wrap="wrap">
              <Flex align="center" gap="1">
                <Text weight="semibold">Always pre-computed</Text>
                <Tooltip content="Used for post-stratification, which pre-computes them.">
                  <Flex
                    tabIndex={0}
                    aria-label="More information about always pre-computed dimensions"
                    display="inline-flex"
                  >
                    <PiInfo color="var(--color-text-low)" />
                  </Flex>
                </Tooltip>
              </Flex>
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
          </Box>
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
                        weight="medium"
                        color={reason ? "text-low" : undefined}
                        mono={row.source === "exposureQuery"}
                        maxWidth={280}
                      />
                    </TableCell>
                    <TableCell>{row.sourceLabel}</TableCell>
                    <TableCell>
                      <Flex gap="1" wrap="wrap">
                        {row.identifierTypes.map((t) => (
                          <Badge
                            key={t}
                            label={t}
                            color="gray"
                            variant="soft"
                            radius="small"
                          />
                        ))}
                      </Flex>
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
      </Flex>
    </ModalStandard>
  );
}
