import { InformationSchemaInterface } from "shared/types/integrations";
import { PiArrowClockwise, PiDatabase } from "react-icons/pi";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import Tooltip from "@/components/Tooltip/Tooltip";
import LoadingSpinner from "@/components/LoadingSpinner";
import Field from "@/components/Forms/Field";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import AreaWithHeader from "./AreaWithHeader";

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
          <Flex align="center" gap="6px" minHeight="24px">
            <Text color="text-low">
              <PiDatabase size={16} style={{ display: "block" }} />
            </Text>
            <Text weight="semibold" truncate title={datasourceName}>
              {datasourceName}
            </Text>
            {informationSchema && !informationSchema.error && (
              <Flex align="center" flexShrink="0" ml="auto">
                <Tooltip
                  body={
                    <div>
                      <div>
                        {`Last Updated: ${new Date(
                          informationSchema.dateUpdated,
                        ).toLocaleString()}`}
                      </div>
                      {!canRunQueries ? (
                        <Callout status="warning" size="sm" mt="2">
                          You don&apos;t have permission to load tables for this
                          Data Source.
                        </Callout>
                      ) : null}
                    </div>
                  }
                  tipPosition="top"
                  style={{ display: "flex" }}
                >
                  <IconButton
                    type="button"
                    variant="ghost"
                    color="gray"
                    size="1"
                    aria-label="Refresh tables"
                    // Ghost buttons bleed 4px by default; keep the box on the
                    // search field's edge.
                    style={{ margin: 0 }}
                    disabled={fetching || !canRunQueries}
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
                  >
                    {fetching ? <LoadingSpinner /> : <PiArrowClockwise />}
                  </IconButton>
                </Tooltip>
              </Flex>
            )}
          </Flex>
          {informationSchema && !informationSchema.error && (
            <Box mt="1">
              <Field
                size="legacy"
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
