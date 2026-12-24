import React, { FC, useState } from "react";
import { DimensionInterface } from "shared/types/dimension";
import { useRouter } from "next/router";
import { ago } from "shared/dates";
import { getExposureQueryIdentifierTypes } from "shared/util";
import { Box, Flex } from "@radix-ui/themes";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import Link from "@/ui/Link";
import LoadingOverlay from "@/components/LoadingOverlay";
import Button from "@/ui/Button";
import DimensionForm from "@/components/Dimensions/DimensionForm";
import { useDefinitions } from "@/services/DefinitionsContext";
import { envAllowsCreatingDimensions, hasFileConfig } from "@/services/env";
import { useAuth } from "@/services/auth";
import { DocLink } from "@/components/DocLink";
import Code, { Language } from "@/components/SyntaxHighlighting/Code";
import Tooltip from "@/components/Tooltip/Tooltip";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAddComputedFields, useSearch } from "@/services/search";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import {
  DropdownMenu,
  DropdownMenuItem,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import { EAQ_ANCHOR_ID } from "@/pages/datasources/[did]";
import {
  OfficialCell,
  OfficialColumnHeader,
  hasOfficialItem,
  officialNameCellStyle,
} from "@/components/OfficialBadgeColumn";
import { useUser } from "@/services/UserContext";
import DimensionsList from "@/components/Dimensions/DimensionConfig/DimensionsList";
import { DIMENSION_CONFIG_FLAG } from "@/services/datasources";

type ExperimentDimensionItem = {
  id: string;
  dimension: string;
  datasourceName: string;
  datasourceId: string;
  identifierTypes: string[];
};

function getExperimentDimensions(
  datasources: DataSourceInterfaceWithParams[],
): ExperimentDimensionItem[] {
  const collapsedExperimentDimensions: Record<string, ExperimentDimensionItem> =
    {};

  datasources.forEach((ds) => {
    ds.settings.queries?.exposure?.forEach((eq) => {
      eq.dimensions.forEach((d) => {
        const key = `${d}-${ds.id}`;
        collapsedExperimentDimensions[key] ??= {
          id: key,
          dimension: d,
          datasourceName: ds.name,
          datasourceId: ds.id,
          identifierTypes: [],
        };
        const { identifierTypes } = collapsedExperimentDimensions[key];
        for (const identifierType of getExposureQueryIdentifierTypes(eq)) {
          if (!identifierTypes.includes(identifierType)) {
            identifierTypes.push(identifierType);
          }
        }
      });
    });
  });

  const experimentDimensions = Object.values(collapsedExperimentDimensions);
  return experimentDimensions;
}

const LegacyDimensionsPage: FC = () => {
  const {
    dimensions,
    datasources,
    getDatasourceById,
    ready,
    error,
    mutateDefinitions,
  } = useDefinitions();
  const { getOwnerDisplay } = useUser();
  const router = useRouter();

  const permissionsUtil = usePermissionsUtil();
  const hasCreateDimensionPermission = permissionsUtil.canCreateDimension({});
  const orgCanCreateDimensions = hasFileConfig()
    ? envAllowsCreatingDimensions()
    : true;

  const [dimensionForm, setDimensionForm] =
    useState<null | Partial<DimensionInterface>>(null);

  const { apiCall } = useAuth();

  const experimentDimensions = getExperimentDimensions(datasources);

  const {
    items,
    SortableTableColumnHeader: SortableTableColumnHeaderExperiment,
    pagination,
  } = useSearch({
    items: experimentDimensions,
    localStorageKey: "dimensions",
    defaultSortField: "dimension",
    defaultSortDir: 1,
    searchFields: [
      "dimension",
      "datasourceName",
      "datasourceId",
      "identifierTypes",
    ],
    pageSize: 10,
  });

  const showOfficial = hasOfficialItem(dimensions);
  const nameCellStyle = showOfficial ? officialNameCellStyle : undefined;
  const dimensionsWithOwners = useAddComputedFields(
    dimensions,
    (dimension) => ({ ownerNameDisplay: getOwnerDisplay(dimension.owner) }),
    [getOwnerDisplay],
  );

  const {
    items: unitDimensionsItems,
    SortableTableColumnHeader: SortableTableColumnHeaderUnit,
    pagination: unitPagination,
  } = useSearch({
    items: dimensionsWithOwners,
    localStorageKey: "unitDimensions",
    defaultSortField: "name",
    defaultSortDir: 1,
    searchFields: ["name", "owner", "description", "sql"],
    pageSize: 20,
  });

  if (!error && !ready) {
    return <LoadingOverlay />;
  }

  const hasValidDataSources = !!datasources.filter(
    (d) => d.properties?.dimensions,
  )[0];

  if (!hasValidDataSources) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <Flex align="center" gap="2" mb="3">
          <h1 style={{ margin: 0 }}>Dimensions</h1>
          <DocLink useRadix={false} docSection="dimensions">
            View Documentation
          </DocLink>
        </Flex>
        <Callout status="info">
          Dimensions are only available if you connect GrowthBook to a
          compatible data source (Snowflake, Redshift, BigQuery, ClickHouse,
          Athena, Postgres, MySQL, MS SQL, Presto, Databricks, or Mixpanel).
          Support for other data sources like Google Analytics is coming soon.
        </Callout>
      </Box>
    );
  }

  if (error) {
    return (
      <Callout status="error">
        There was an error loading the list of dimensions
      </Callout>
    );
  }

  return (
    <Box className="container-fluid pagecontents" p="3">
      {dimensionForm && (
        <DimensionForm
          close={() => setDimensionForm(null)}
          current={dimensionForm}
        />
      )}
      <Flex mb="3" direction="column">
        <Box>
          <h1 style={{ margin: 0 }}>Exposure Dimensions</h1>
        </Box>
        <Box mb="3">
          <Text as="p" m="0">
            Exposure Dimensions are columns in your experiment assignment
            queries, captured at the point-in-time that a unit is put into an
            experiment - for example, &quot;browser&quot; or
            &quot;referrer&quot;. They are the preferred way to specify
            dimensions.
          </Text>
        </Box>
        <Table
          variant="list"
          stickyHeader
          roundedCorners
          scrollX
          stickyLastColumn
        >
          <TableHeader>
            <TableRow>
              <SortableTableColumnHeaderExperiment field="dimension">
                Name
              </SortableTableColumnHeaderExperiment>
              <SortableTableColumnHeaderExperiment field="datasourceName">
                Data Source
              </SortableTableColumnHeaderExperiment>
              <SortableTableColumnHeaderExperiment field="identifierTypes">
                Identifier Types
              </SortableTableColumnHeaderExperiment>
              <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => {
              return (
                <TableRow
                  key={`${item.dimension}-${item.datasourceId}`}
                  align="start"
                >
                  <TableCell>{item.dimension}</TableCell>
                  <TableCell>
                    <Link href={`/datasources/${item.datasourceId}`}>
                      {item.datasourceName ?? item.datasourceId}
                    </Link>
                  </TableCell>
                  <TableCell
                    style={{ maxWidth: "20ch", wordWrap: "break-word" }}
                  >
                    {item.identifierTypes.join(", ")}
                  </TableCell>
                  <TableCell
                    justify="end"
                    style={{ width: ROW_MENU_COLUMN_WIDTH }}
                  >
                    <DropdownMenu
                      trigger={
                        <RowMenuTrigger
                          label={`Actions for ${item.dimension}`}
                        />
                      }
                      menuPlacement="end"
                      variant="soft"
                    >
                      <DropdownMenuItem
                        onClick={() => {
                          router.push(
                            `/datasources/${item.datasourceId}#${EAQ_ANCHOR_ID}`,
                          );
                        }}
                      >
                        Manage via Data Source
                      </DropdownMenuItem>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {pagination}
      </Flex>
      <Flex align="center" justify="between" mb="3" wrap="wrap" gap="3">
        <h1 style={{ margin: 0 }}>SQL Dimensions</h1>
        {orgCanCreateDimensions && (
          <Tooltip
            body="You don't have permission to add dimensions."
            shouldDisplay={!hasCreateDimensionPermission}
          >
            <Button
              disabled={!hasCreateDimensionPermission}
              onClick={() => {
                setDimensionForm({});
              }}
            >
              Add SQL Dimension
            </Button>
          </Tooltip>
        )}
      </Flex>
      {dimensions.length > 0 && (
        <Box mb="4">
          <Text as="p" mb="3">
            SQL Dimensions are separate queries that look up an attribute of
            your units by identifier - for example, &quot;subscription
            plan&quot; or &quot;age group&quot;. GrowthBook will join these
            dimensions to your units in the exposure query to let you drill down
            into experiment results.
          </Text>
          <Table
            variant="list"
            stickyHeader
            roundedCorners
            scrollX
            stickyLastColumn
          >
            <TableHeader>
              <TableRow>
                {showOfficial ? <OfficialColumnHeader /> : null}
                <SortableTableColumnHeaderUnit
                  field="name"
                  style={nameCellStyle}
                >
                  Name
                </SortableTableColumnHeaderUnit>
                <SortableTableColumnHeaderUnit field="ownerNameDisplay">
                  Owner
                </SortableTableColumnHeaderUnit>
                <TableColumnHeader className="d-none d-sm-table-cell">
                  Data Source
                </TableColumnHeader>
                <TableColumnHeader className="d-none d-md-table-cell">
                  Identifier Type
                </TableColumnHeader>
                <TableColumnHeader className="d-none d-lg-table-cell">
                  Definition
                </TableColumnHeader>
                <SortableTableColumnHeaderUnit field="dateUpdated">
                  Date Updated
                </SortableTableColumnHeaderUnit>
                <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {unitDimensionsItems.map((s) => {
                const datasource = getDatasourceById(s.datasource);
                const language: Language =
                  datasource?.properties?.queryLanguage || "sql";
                const canEdit =
                  !s.managedBy && permissionsUtil.canUpdateDimension(s, {});
                const canDelete =
                  !s.managedBy && permissionsUtil.canDeleteDimension(s);
                return (
                  <TableRow key={s.id} align="start">
                    {showOfficial ? (
                      <OfficialCell type="Dimension" managedBy={s.managedBy} />
                    ) : null}
                    <TableCell style={nameCellStyle}>
                      {s.name}{" "}
                      {s.description ? <Tooltip body={s.description} /> : null}
                    </TableCell>
                    <TableCell>{s.ownerNameDisplay}</TableCell>
                    <TableCell className="d-none d-sm-table-cell">
                      {datasource && (
                        <>
                          <Link href={`/datasources/${datasource.id}`}>
                            {datasource.name}
                          </Link>{" "}
                          {datasource.description ? (
                            <Tooltip body={datasource.description} />
                          ) : null}
                        </>
                      )}
                    </TableCell>
                    <TableCell className="d-none d-md-table-cell">
                      {datasource?.properties?.userIds
                        ? s.userIdType || "user_id"
                        : ""}
                    </TableCell>
                    <TableCell
                      className="d-none d-lg-table-cell"
                      style={{ maxWidth: "30em" }}
                    >
                      <Code
                        language={language}
                        code={s.sql}
                        expandable={true}
                      />
                    </TableCell>
                    <TableCell>
                      {s.dateUpdated ? ago(s.dateUpdated) : <span>-</span>}
                    </TableCell>
                    <TableCell
                      justify="end"
                      style={{ width: ROW_MENU_COLUMN_WIDTH }}
                    >
                      {canEdit || canDelete ? (
                        <DropdownMenu
                          trigger={
                            <RowMenuTrigger label={`Actions for ${s.name}`} />
                          }
                          menuPlacement="end"
                          variant="soft"
                        >
                          {canEdit ? (
                            <DropdownMenuItem
                              onClick={() => setDimensionForm(s)}
                            >
                              Edit
                            </DropdownMenuItem>
                          ) : null}
                          {canDelete ? (
                            <DropdownMenuItem
                              color="red"
                              confirmation={{
                                confirmationTitle: `Delete ${s.name}`,
                                cta: "Delete",
                                submit: async () => {
                                  await apiCall(`/dimensions/${s.id}`, {
                                    method: "DELETE",
                                  });
                                  await mutateDefinitions({});
                                },
                              }}
                            >
                              Delete
                            </DropdownMenuItem>
                          ) : null}
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {unitPagination}
        </Box>
      )}
      {!error && dimensions.length === 0 && orgCanCreateDimensions && (
        <Callout status="info">
          You don&apos;t have any SQL Dimensions defined yet.{" "}
          {hasCreateDimensionPermission &&
            "Click the button above to create your first one."}
        </Callout>
      )}
      {!error && dimensions.length === 0 && !orgCanCreateDimensions && (
        <Callout status="info">
          It looks like you have a <code>config.yml</code> file. Dimensions
          defined there will show up on this page.{" "}
          <DocLink useRadix={false} docSection="config_yml">
            View Documentation
          </DocLink>
        </Callout>
      )}
    </Box>
  );
};

const DimensionsPage: FC = () => {
  // Evaluating the flag here logs the rollout experiment's exposure
  const newPage = useFeatureIsOn(DIMENSION_CONFIG_FLAG);
  return newPage ? <DimensionsList /> : <LegacyDimensionsPage />;
};

export default DimensionsPage;
