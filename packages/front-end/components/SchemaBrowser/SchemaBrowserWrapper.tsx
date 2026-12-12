import { InformationSchemaInterface } from "shared/types/integrations";
import { PiDatabase } from "react-icons/pi";
import { Box } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import Field from "@/components/Forms/Field";
import AreaWithHeader from "./AreaWithHeader";
import SchemaPanelHeader, { SchemaRefreshButton } from "./SchemaPanelHeader";
import actionStyles from "./SchemaBrowserSqlActions.module.scss";

export default function SchemaBrowserWrapper({
  children,
  datasourceName,
  datasourceId,
  informationSchema,
  canRunQueries,
  setFetching,
  setError,
  fetching,
  tableFilter,
  onTableFilterChange,
}: {
  children: React.ReactNode;
  datasourceName: string;
  datasourceId: string;
  informationSchema?: InformationSchemaInterface;
  setError: (error: string | null) => void;
  setFetching: (fetching: boolean) => void;
  canRunQueries: boolean;
  fetching: boolean;
  tableFilter: string;
  onTableFilterChange: (value: string) => void;
}) {
  const { apiCall } = useAuth();

  return (
    <AreaWithHeader
      backgroundColor="var(--color-surface)"
      header={
        <>
          <SchemaPanelHeader
            icon={<PiDatabase className={actionStyles.icon} />}
            title={datasourceName}
            actions={
              informationSchema && !informationSchema.error ? (
                <SchemaRefreshButton
                  label="Refresh tables"
                  dateUpdated={informationSchema.dateUpdated}
                  blockedReason={
                    canRunQueries
                      ? undefined
                      : "You don't have permission to load tables for this Data Source."
                  }
                  fetching={fetching}
                  onClick={async () => {
                    setError(null);
                    try {
                      await apiCall<{
                        status: number;
                        message?: string;
                      }>(`/datasource/${datasourceId}/schema`, {
                        method: "PUT",
                        body: JSON.stringify({
                          informationSchemaId: informationSchema.id,
                        }),
                      });
                      setFetching(true);
                    } catch (e) {
                      setError(e.message);
                    }
                  }}
                />
              ) : null
            }
          />
          {informationSchema && !informationSchema.error && (
            <Box mt="2">
              <Field
                size="legacy"
                containerStyle={{ marginBottom: 0 }}
                type="search"
                value={tableFilter}
                onChange={(e) => onTableFilterChange(e.target.value)}
                placeholder="Search..."
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                  }
                }}
              />
            </Box>
          )}
        </>
      }
    >
      {children}
    </AreaWithHeader>
  );
}
