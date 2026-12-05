import { Box, Flex } from "@radix-ui/themes";
import { Select, SelectItem } from "@/ui/Select";
import MultiSelectField from "@/ui/MultiSelectField";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import TruncatedText from "@/ui/TruncatedText";
import useOrgSettings from "@/hooks/useOrgSettings";
import useFeatureUsageSource from "./useFeatureUsageSource";

/** Data Source first, then environments, for reading a flag's evaluations. */
export default function FeatureUsageSourcePickers({
  source,
}: {
  source: ReturnType<typeof useFeatureUsageSource>;
}) {
  const settings = useOrgSettings();
  const {
    candidates,
    datasource,
    setDatasourceId,
    environments,
    setEnvironments,
    canFilterEnvironments,
    datasourceEnvironments,
    environmentOptions,
    missingEnvironments,
  } = source;
  if (!datasource) return null;

  return (
    <Box mb="3">
      <Flex gap="4" align="start" wrap="wrap">
        {candidates.length > 1 && (
          <Box width="320px">
            <Select
              size="md"
              label="Data Source"
              value={datasource.id}
              setValue={setDatasourceId}
            >
              {candidates.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  <TruncatedText
                    text={`${d.name}${d.description ? ` — ${d.description}` : ""}${
                      d.id === settings.defaultDataSource ? " (default)" : ""
                    }`}
                    maxWidth={280}
                    focusable={false}
                  />
                </SelectItem>
              ))}
            </Select>
          </Box>
        )}
        {canFilterEnvironments && (
          <Box width="320px">
            <MultiSelectField
              size="md"
              label="Environments"
              placeholder={
                datasourceEnvironments.length
                  ? `All (${datasourceEnvironments.join(", ")})`
                  : "All Environments"
              }
              value={environments}
              options={environmentOptions.map((e) => ({ label: e, value: e }))}
              onChange={setEnvironments}
            />
          </Box>
        )}
      </Flex>
      {missingEnvironments && (
        <Callout
          status="info"
          size="sm"
          mt="2"
          action={
            <Link href={`/datasources/${datasource.id}`}>Set environments</Link>
          }
        >
          {datasource.name} has no environments set, so every environment is
          offered.
        </Callout>
      )}
    </Box>
  );
}
