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
 * environments in one Data Source combine.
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
    canFilterEnvironments,
    environmentGroups,
  } = source;
  if (!datasource || !canFilterEnvironments || !environmentGroups.length) {
    return null;
  }
  const grouped = environmentGroups.length > 1;
  const label = environments.length
    ? environments.join(", ")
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
              {g.environments.map((env) => (
                <Checkbox
                  key={env}
                  label={env}
                  size="sm"
                  value={
                    g.datasource.id === datasource.id &&
                    environments.includes(env)
                  }
                  setValue={() => toggleEnvironment(env)}
                />
              ))}
            </Flex>
          ))}
        </Flex>
      }
    />
  );
}
