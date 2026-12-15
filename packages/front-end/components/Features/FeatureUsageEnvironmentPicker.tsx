import { PiCaretDown } from "react-icons/pi";
import { Flex } from "@radix-ui/themes";
import { Popover } from "@/ui/Popover";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import useFeatureUsageSource from "./useFeatureUsageSource";

/**
 * Picks the environments to read evaluations from. Only environments in one
 * Data Source combine. Environments are grouped under their Data Source's
 * name only when that's needed to tell which one is read: when an environment
 * is in more than one, or a Data Source's query can't filter environments and
 * is offered as a whole.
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
  const listedEnvironments = environmentGroups.flatMap((g) =>
    g.canFilterEnvironments ? g.environments : [],
  );
  const showDataSources =
    grouped &&
    (environmentGroups.some((g) => !g.canFilterEnvironments) ||
      new Set(listedEnvironments).size < listedEnvironments.length);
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
        <Flex
          direction="column"
          gap={showDataSources ? "3" : "2"}
          aria-label="Environments"
        >
          {environmentGroups.map((g) => (
            <Flex key={g.datasource.id} direction="column" gap="2">
              {showDataSources && (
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
