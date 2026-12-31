import React, { useState } from "react";
import { useRouter } from "next/router";
import { SavedQuery } from "shared/validators";
import { Box, Flex, Text } from "@radix-ui/themes";
import { ago, datetime } from "shared/dates";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";
import Link from "@/ui/Link";
import { useDefinitions } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import LoadingOverlay from "@/components/LoadingOverlay";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import Metadata from "@/ui/Metadata";
import SqlExplorerModal from "@/components/SchemaBrowser/SqlExplorerModal";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { DataVisualizationDisplay } from "@/components/DataViz/SqlExplorerDataVisualization";
import Callout from "@/ui/Callout";
import PageHead from "@/components/Layout/PageHead";
import DisplayTestQueryResults from "@/components/Settings/DisplayTestQueryResults";
import { useAuth } from "@/services/auth";
import MoreMenu from "@/components/Dropdown/MoreMenu";
import DeleteButton from "@/components/DeleteButton/DeleteButton";

type RefreshResult = {
  results: Record<string, unknown>[];
  duration: number;
  sql: string;
  error: string;
};

export default function SqlQueryDetail() {
  const router = useRouter();
  const { id } = router.query;
  const [editModalOpen, setEditModalOpen] = useState(false);
  const { getDatasourceById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [debugResults, setDebugResults] = useState<null | RefreshResult>(null);

  const { apiCall } = useAuth();

  // Fetch the saved query details using the query ID
  const { data, error, mutate } = useApi<{
    savedQuery: SavedQuery;
  }>(`/saved-queries/${id}`);

  if (error) {
    return (
      <div className="container pagecontents">
        <Callout status="error">
          Failed to load saved query: {error.message}
        </Callout>
      </div>
    );
  }

  if (!data) {
    return <LoadingOverlay />;
  }

  const { savedQuery } = data;
  const datasource = getDatasourceById(savedQuery.datasourceId);

  const canEdit = datasource
    ? permissionsUtil.canUpdateSqlExplorerQueries(datasource, {})
    : false;

  const canDelete = datasource
    ? permissionsUtil.canDeleteSqlExplorerQueries(datasource)
    : false;

  return (
    <div className="container pagecontents">
      <PageHead
        breadcrumb={[
          { display: "SQL Explorer", href: "/sql-explorer" },
          { display: savedQuery.name },
        ]}
      />
      <Flex align="center" gap="3" mb="2" wrap="wrap">
        {/* Below this width, the actions take a row of their own. */}
        <Box flexGrow="1" flexShrink="1" flexBasis="300px" minWidth="0">
          <Heading
            as="h1"
            size="xl"
            weight="medium"
            overflowWrap="anywhere"
            mb="0"
          >
            {savedQuery.name}
          </Heading>
        </Box>
        <Box>
          <Text color="gray" size="1">
            Refreshed{" "}
            <span title={datetime(savedQuery.dateUpdated)}>
              {ago(savedQuery.dateUpdated)}
            </span>
          </Text>
        </Box>
        {canEdit && (
          <Button
            onClick={async () => {
              setDebugResults(null);
              try {
                const res = await apiCall<{
                  debugResults?: RefreshResult;
                }>(`/saved-queries/${savedQuery.id}/refresh`, {
                  method: "POST",
                });
                if (res.debugResults) {
                  setDebugResults(res.debugResults);
                } else {
                  mutate();
                }
              } catch (e) {
                setDebugResults({
                  results: [],
                  duration: 0,
                  sql: savedQuery.sql,
                  error: e.message,
                });
                return;
              }
            }}
            variant="solid"
          >
            Refresh
          </Button>
        )}
        {canEdit && (
          <Button onClick={() => setEditModalOpen(true)} variant="outline">
            Edit
          </Button>
        )}
        <MoreMenu>
          {canDelete && (
            <DeleteButton
              useRadix={false}
              className="dropdown-item"
              onClick={async () => {
                await apiCall(`/saved-queries/${savedQuery.id}`, {
                  method: "DELETE",
                });
                router.push("/sql-explorer");
              }}
              displayName="Saved Query"
              useIcon={false}
              text="Delete"
            />
          )}
        </MoreMenu>
      </Flex>

      {datasource ? (
        <Box mb="3">
          <Metadata
            label="Data Source"
            value={
              <Link href={`/datasources/${datasource.id}`} weight="bold">
                {datasource.name}
              </Link>
            }
          />
        </Box>
      ) : null}

      <Flex direction="column" gap="4" mb="2">
        {debugResults && (
          <DisplayTestQueryResults
            duration={debugResults.duration || 0}
            results={debugResults.results || []}
            sql={debugResults.sql || ""}
            error={debugResults.error || ""}
            allowDownload={false}
            showSampleHeader={false}
            close={() => setDebugResults(null)}
          />
        )}

        {/* Cleared results are no rows, not an empty answer, so charts and
            the table would mislead */}
        {savedQuery.resultsExpiredAt ? (
          <Callout status="info">
            Results are removed after {PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS}{" "}
            days.{" "}
            {canEdit ? (
              <>
                Click <strong>Refresh</strong> to run the query again.
              </>
            ) : (
              "Ask someone who can edit this report to refresh it."
            )}
          </Callout>
        ) : null}

        {!savedQuery.resultsExpiredAt &&
          savedQuery.dataVizConfig?.map((config, index) => (
            <Box
              key={index}
              className="appbox py-4 mb-0"
              style={{ maxHeight: "500px", overflow: "auto" }}
            >
              <DataVisualizationDisplay
                dataVizConfig={config}
                rows={savedQuery.results?.results || []}
              />
            </Box>
          ))}

        {savedQuery.results && !savedQuery.resultsExpiredAt ? (
          <Box
            style={{
              height: 500,
              position: "relative",
              overflow: "auto",
            }}
          >
            <DisplayTestQueryResults
              duration={savedQuery.results?.duration || 0}
              results={savedQuery.results?.results || []}
              sql={savedQuery.results?.sql || ""}
              error={savedQuery.results?.error || ""}
              allowDownload={true}
              showSampleHeader={false}
            />
          </Box>
        ) : null}
      </Flex>

      {/* Edit modal */}
      {editModalOpen && (
        <SqlExplorerModal
          close={() => {
            setEditModalOpen(false);
          }}
          initial={savedQuery}
          id={savedQuery.id}
          mutate={mutate}
          trackingEventModalSource="saved-query-id-page"
        />
      )}
    </div>
  );
}
