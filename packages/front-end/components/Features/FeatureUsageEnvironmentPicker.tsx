import { PiCaretDown } from "react-icons/pi";
import { Flex } from "@radix-ui/themes";
import { Popover } from "@/ui/Popover";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import useFeatureUsageSource from "./useFeatureUsageSource";

/**
 * Picks the environments to read evaluations from. Environments are grouped
 * by the Data Source that holds them when there is more than one, and only
 * environments in one Data Source combine. A Data Source whose query can't
 * filter environments is offered as a whole.
 */
export default function FeatureUsageEnvironmentPicker({
  source,
  size = "sm",
}: {
  source: ReturnType<typeof useFeatureUsageSource>;
  size?: "sm" | "md";
}) {
  const {
    datasource,
    environments,
    toggleEnvironment,
    selectDataSource,
    canFilterEnvironments,
    environmentGroups,
  } = source;
  const grouped = environmentGroups.length > 1;
  // With one Data Source that reads every environment, there's nothing to pick
  if (!datasource || (!canFilterEnvironments && !grouped)) return null;
  // A Data Source read whole is named, so it's clear which one is read
  const label = environments.length
    ? environments.join(", ")
    : !canFilterEnvironments
      ? datasource.name
      : "All Environments";

  return (
    <Popover
      side="bottom"
      align="start"
      trigger={
        <Button
          variant="outline"
          color="gray"
          size={size}
          icon={<PiCaretDown />}
          iconPosition="right"
          truncate
          aria-label={`Environments: ${label}`}
        >
          {label}
        </Button>
      }
      content={
        <Flex direction="column" gap="3" aria-label="Environments">
          {environmentGroups.map((g) => (
            <Flex key={g.datasource.id} direction="column" gap="2">
              {grouped && (
                <Text size="sm" weight="medium" color="text-mid">
                  {g.datasource.name}
                </Text>
              )}
              {!g.canFilterEnvironments ? (
                <Checkbox
                  label="All Environments"
                  size="sm"
                  value={g.datasource.id === datasource.id}
                  disabled={g.datasource.id === datasource.id}
                  setValue={() => selectDataSource(g.datasource.id)}
                />
              ) : (
                g.environments.map((env) => {
                  const checked =
                    g.datasource.id === datasource.id &&
                    environments.includes(env);
                  return (
                    <Checkbox
                      key={env}
                      label={env}
                      size="sm"
                      value={checked}
                      // At least one environment stays picked
                      disabled={checked && environments.length === 1}
                      setValue={() => toggleEnvironment(env, g.datasource.id)}
                    />
                  );
                })
              )}
            </Flex>
          ))}
        </Flex>
      }
    />
  );
}
