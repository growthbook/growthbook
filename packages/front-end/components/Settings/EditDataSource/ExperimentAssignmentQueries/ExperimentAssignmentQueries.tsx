import React, { FC, Fragment, useCallback, useMemo, useState } from "react";
import {
  DataSourceInterfaceWithParams,
  ExposureQuery,
} from "shared/types/datasource";
import cloneDeep from "lodash/cloneDeep";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { PiCaretRight, PiDotsThreeVertical, PiPlus } from "react-icons/pi";
import { Box, Card, Flex, IconButton } from "@radix-ui/themes";
import { DimensionSlicesInterface } from "shared/types/dimension";
import {
  getExposureQueryIdentifierTypes,
  isEventForwarderManaged,
} from "shared/util";
import Heading from "@/ui/Heading";
import {
  EVENT_FORWARDER_MANAGED_TOOLTIP,
  EventForwarderManagedBadge,
} from "@/components/Settings/EditDataSource/EventForwarderManaged";
import { DataSourceQueryEditingModalBaseProps } from "@/components/Settings/EditDataSource/types";
import Code from "@/components/SyntaxHighlighting/Code";
import { ExperimentAssignmentQueryModal } from "@/components/Settings/EditDataSource/ExperimentAssignmentQueries/ExperimentAssignmentQueryModal";
import Button from "@/ui/Button";
import { UpdateDimensionMetadataModal } from "@/components/Settings/EditDataSource/DimensionMetadata/UpdateDimensionMetadata";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import { CustomDimensionMetadata } from "@/components/Settings/EditDataSource/DimensionMetadata/DimensionSlicesRunner";
import ProjectBadges from "@/components/ProjectBadges";
import UITooltip from "@/ui/Tooltip";
import { DIMENSION_CONFIG_FLAG } from "@/services/datasources";
import Link from "@/ui/Link";
import Text from "@/ui/Text";

type ExperimentAssignmentQueriesProps = DataSourceQueryEditingModalBaseProps;
type UIMode = "view" | "edit" | "add" | "dimension";
export const ExperimentAssignmentQueries: FC<
  ExperimentAssignmentQueriesProps
> = ({ dataSource, onSave, onCancel, canEdit = true }) => {
  // Also logs the rollout experiment's exposure, since this section is the
  // other entry point that differs between its arms.
  const dimensionsPage = useFeatureIsOn(DIMENSION_CONFIG_FLAG);
  const initialOpenIndexes: boolean[] = Array.from(
    Array(dataSource.settings?.queries?.exposure?.length || 0),
  ).fill(true);

  const [uiMode, setUiMode] = useState<UIMode>("view");
  const [editingIndex, setEditingIndex] = useState<number>(-1);
  const [openIndexes, setOpenIndexes] = useState<boolean[]>(initialOpenIndexes);

  const permissionsUtil = usePermissionsUtil();
  const canAdd = canEdit && permissionsUtil.canAddExposureQuery(dataSource);
  // A query needs at least one identifier type to map a column to
  const hasIdentifiers = !!dataSource.settings?.userIdTypes?.length;
  const canEditQuery = (query: ExposureQuery) =>
    canEdit && permissionsUtil.canUpdateExposureQuery(query, dataSource);

  const handleExpandCollapseForIndex = useCallback(
    (index) => () => {
      const currentValue = openIndexes[index] || false;
      const updatedOpenIndexes = [...openIndexes];
      updatedOpenIndexes[index] = !currentValue;

      setOpenIndexes(updatedOpenIndexes);
    },
    [openIndexes],
  );

  const handleCancel = useCallback(() => {
    setUiMode("view");
    setEditingIndex(-1);
    onCancel();
  }, [onCancel]);

  const experimentExposureQueries = useMemo(
    () => dataSource.settings?.queries?.exposure || [],
    [dataSource.settings?.queries?.exposure],
  );

  const handleAdd = useCallback(() => {
    setUiMode("add");
    setEditingIndex(experimentExposureQueries.length);
  }, [experimentExposureQueries]);

  const handleActionClicked = useCallback(
    (idx: number, uiMode: UIMode) => async () => {
      setEditingIndex(idx);
      setUiMode(uiMode);
    },
    [],
  );

  const handleActionDeleteClicked = useCallback(
    (idx: number) => async () => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);

      // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
      copy.settings.queries.exposure.splice(idx, 1);

      await onSave(copy);
    },
    [onSave, dataSource],
  );

  const handleSave = useCallback(
    (idx: number) => async (exposureQuery: ExposureQuery) => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
      // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
      copy.settings.queries.exposure[idx] = exposureQuery;
      await onSave(copy);
    },
    [dataSource, onSave],
  );

  const [validatingQuery, setValidatingQuery] = useState(false);

  const handleValidate = useCallback(
    () => async () => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
      setValidatingQuery(true);
      await onSave(copy);
      setValidatingQuery(false);
    },
    [dataSource, onSave],
  );

  if (!dataSource) {
    console.error("ImplementationError: dataSource cannot be null");
    return null;
  }

  return (
    <Box>
      <Flex align="center" gap="2" mb="3" justify="between">
        <Box>
          <Flex align="center" gap="3" mb="0">
            <Heading as="h3" size="md" mb="0">
              Experiment Assignment Queries
            </Heading>
            <Badge
              label={experimentExposureQueries.length + ""}
              color="gray"
              radius="medium"
            />
          </Flex>
        </Box>

        <Box>
          <UITooltip
            content="Needs an identifier type"
            enabled={canAdd && !hasIdentifiers}
          >
            <span style={{ display: "inline-flex" }}>
              <Button
                onClick={handleAdd}
                disabled={!canAdd || !hasIdentifiers}
                icon={<PiPlus />}
              >
                Add
              </Button>
            </span>
          </UITooltip>
        </Box>
      </Flex>
      <p>
        Queries that return a list of experiment variation assignment events.
        Returns a record of which experiment variation was assigned to each
        user.
      </p>

      {/* region Empty state */}
      {experimentExposureQueries.length === 0 ? (
        <Callout status="info">
          No experiment assignment queries. Assignment queries are required for
          experiment analysis.
        </Callout>
      ) : null}
      {/* endregion Empty state */}

      {experimentExposureQueries.map((query, idx) => {
        const isOpen = openIndexes[idx] || false;
        const isManaged = isEventForwarderManaged(query);
        const managedTooltip = isManaged
          ? EVENT_FORWARDER_MANAGED_TOOLTIP
          : undefined;

        return (
          <Card mt="3" key={query.id}>
            <Flex align="start" justify="between" py="2" px="3" gap="3">
              {/* region Title Bar */}
              <Box width="100%">
                <Heading as="h4" size="sm" mb="0">
                  {query.name}
                  {isManaged && (
                    <EventForwarderManagedBadge type="assignment query" />
                  )}
                </Heading>
                {query.description && (
                  <p className="text-muted mb-0 mt-1">{query.description}</p>
                )}

                <Flex gap="4" wrap="wrap" align="center">
                  <Box>
                    <strong className="font-weight-semibold">
                      Identifiers:{" "}
                    </strong>
                    {getExposureQueryIdentifierTypes(query).map(
                      (identifierType, index) => (
                        <Fragment key={identifierType}>
                          {index ? ", " : ""}
                          <code>{identifierType}</code>
                        </Fragment>
                      ),
                    )}
                  </Box>
                  <Box>
                    <strong className="font-weight-semibold">
                      Dimension Columns:{" "}
                    </strong>
                    {query.dimensions.map((d, i) => (
                      <Fragment key={i}>
                        {i ? ", " : ""}
                        <code key={d}>{d}</code>
                      </Fragment>
                    ))}
                    {!query.dimensions.length && (
                      <em className="text-muted">none</em>
                    )}
                  </Box>
                  <Box>
                    <strong className="font-weight-semibold">Projects: </strong>
                    {query.projects?.length ? (
                      <ProjectBadges
                        resourceType="experiment assignment query"
                        projectIds={query.projects}
                      />
                    ) : dataSource.projects?.length ? (
                      <UITooltip content="Inherited from the Data Source">
                        <span>
                          <ProjectBadges
                            resourceType="experiment assignment query"
                            projectIds={dataSource.projects}
                          />
                        </span>
                      </UITooltip>
                    ) : (
                      <ProjectBadges resourceType="experiment assignment query" />
                    )}
                  </Box>
                </Flex>
                {query.error && (
                  <Callout status="error" mt="3">
                    <Box>
                      This query had an error with it the last time it ran:{" "}
                      <Box className="font-weight-bold" py="2">
                        {query.error}
                      </Box>
                      <Box mt="3">
                        <Button
                          color="inherit"
                          onClick={handleValidate()}
                          loading={validatingQuery}
                        >
                          Check it again.
                        </Button>
                        {canEditQuery(query) && !isManaged && (
                          <Button
                            color="inherit"
                            onClick={handleActionClicked(idx, "edit")}
                            style={{ marginLeft: "1rem" }}
                          >
                            Edit it now.
                          </Button>
                        )}
                      </Box>
                    </Box>
                  </Callout>
                )}
              </Box>

              {/* endregion Title Bar */}

              {/* region Actions*/}

              <Flex align="center">
                {canEditQuery(query) && (
                  <DropdownMenu
                    trigger={
                      <IconButton
                        variant="ghost"
                        color="gray"
                        radius="full"
                        size="2"
                        highContrast
                        aria-label={`${query.name} query actions`}
                      >
                        <PiDotsThreeVertical size={18} />
                      </IconButton>
                    }
                    menuPlacement="end"
                    variant="soft"
                  >
                    <DropdownMenuItem
                      onClick={handleActionClicked(idx, "edit")}
                      disabled={isManaged}
                      tooltip={managedTooltip}
                    >
                      Edit Query
                    </DropdownMenuItem>
                    {query.dimensions.length > 0 && !dimensionsPage ? (
                      <DropdownMenuItem
                        onClick={handleActionClicked(idx, "dimension")}
                        disabled={isManaged}
                        tooltip={managedTooltip}
                      >
                        Edit Dimensions
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                      color="red"
                      disabled={isManaged}
                      tooltip={managedTooltip}
                      confirmation={{
                        submit: handleActionDeleteClicked(idx),
                        confirmationTitle: `Delete ${query.name}`,
                        cta: "Delete",
                        getConfirmationContent: async () =>
                          `Are you sure you want to delete experiment assignment query ${query.name}?`,
                      }}
                    >
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenu>
                )}

                <IconButton
                  variant="ghost"
                  color="gray"
                  radius="full"
                  size="2"
                  highContrast
                  ml="3"
                  aria-label={isOpen ? "Collapse query" : "Expand query"}
                  aria-expanded={isOpen}
                  onClick={handleExpandCollapseForIndex(idx)}
                >
                  <PiCaretRight
                    style={{
                      transform: `rotate(${isOpen ? "90deg" : "0deg"})`,
                    }}
                  />
                </IconButton>
              </Flex>

              {/* endregion Actions*/}
            </Flex>

            {isOpen && (
              <Box p="2">
                <Code
                  language="sql"
                  code={query.query}
                  containerClassName="mb-0"
                  expandable
                />
              </Box>
            )}
            {dimensionsPage && query.dimensions.length > 0 && (
              <Box px="2" pb="2" pt={isOpen ? "2" : "3"}>
                <Text color="text-mid">
                  Pre-computing and values for these columns are set on the
                  Dimensions page.{" "}
                  <Link
                    href={`/dimensions?datasource=${encodeURIComponent(dataSource.id)}`}
                  >
                    Manage Dimensions
                  </Link>
                </Text>
              </Box>
            )}
          </Card>
        );
      })}

      {/* region Add/Edit modal */}

      {uiMode === "edit" || uiMode === "add" ? (
        <ExperimentAssignmentQueryModal
          exposureQuery={
            uiMode === "edit"
              ? experimentExposureQueries[editingIndex]
              : undefined
          }
          dataSource={dataSource}
          onSave={handleSave(editingIndex)}
          onCancel={handleCancel}
        />
      ) : null}

      {uiMode === "dimension" ? (
        <UpdateDimensionMetadataModal
          exposureQuery={experimentExposureQueries[editingIndex]}
          datasourceId={dataSource.id}
          close={() => setUiMode("view")}
          onSave={handleSaveDimensionMetadata(editingIndex, dataSource, onSave)}
        />
      ) : null}

      {/* endregion Add/Edit modal */}
    </Box>
  );
};

const handleSaveDimensionMetadata =
  (
    editingIndex: number,
    dataSource: DataSourceInterfaceWithParams,
    onSave: (dataSource: DataSourceInterfaceWithParams) => void,
  ) =>
  async (
    customDimensionMetadata: CustomDimensionMetadata[],
    dimensionSlices?: DimensionSlicesInterface,
  ) => {
    const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
    const exposureQuery = copy.settings?.queries?.exposure?.[editingIndex];

    if (!exposureQuery) {
      throw new Error(
        "Exposure queries out of sync. Refresh the page and try again.",
      );
    }

    exposureQuery.dimensionMetadata = exposureQuery.dimensions.map((d) => {
      const existingMetadata = exposureQuery.dimensionMetadata?.find(
        (m) => m.dimension === d,
      ) ?? {
        dimension: d,
        specifiedSlices: [],
      };

      const trafficSlices = dimensionSlices?.results
        .find((r) => r.dimension === d)
        ?.dimensionSlices.map((s) => s.name);

      const customDimension = customDimensionMetadata?.find(
        (m) => m.dimension === d,
      );

      // if custom slices are defined, use them, otherwise use the traffic slices.
      // If neither are defined, use fall back to the existing values.
      const specifiedSlices = customDimension?.customSlicesArray?.length
        ? customDimension.customSlicesArray
        : (trafficSlices ?? existingMetadata.specifiedSlices);

      return {
        ...existingMetadata,
        specifiedSlices,
        customSlices: !!customDimension?.customSlicesArray?.length,
      };
    });

    // re-order the dimensions array based on the priority
    exposureQuery.dimensions = exposureQuery.dimensions.sort((a, b) => {
      const aMetadata = customDimensionMetadata?.find((m) => m.dimension === a);
      const bMetadata = customDimensionMetadata?.find((m) => m.dimension === b);
      // if missing metadata, put it at the end
      if (!aMetadata) return 1;
      if (!bMetadata) return -1;
      return aMetadata.priority - bMetadata.priority;
    });

    // if dimension slices updated, update the dimension slices id
    if (dimensionSlices) {
      exposureQuery.dimensionSlicesId = dimensionSlices.id;
    }

    await onSave(copy);
  };
