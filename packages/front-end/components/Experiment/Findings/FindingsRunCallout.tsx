import { Flex, Spinner } from "@radix-ui/themes";
import { abbreviateAgo } from "shared/dates";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import { getDimensionDisplayName } from "@/components/Dimensions/DimensionChooser";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  FindingsDimensionGroups,
  FindingsRunState,
  notCheckedCount,
} from "./findingsRunState";

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function DimensionBadges({
  ids,
  color,
  resolveName,
}: {
  ids: string[];
  color?: "red";
  resolveName: (id: string) => string;
}) {
  return (
    <Flex wrap="wrap" gap="1">
      {ids.map((id) => (
        <Badge
          key={id}
          label={resolveName(id)}
          color={color ?? "gray"}
          size="sm"
        />
      ))}
    </Flex>
  );
}

function DimensionsPopoverContent({
  groups,
}: {
  groups: FindingsDimensionGroups;
}) {
  const { dimensions } = useDefinitions();
  const resolveName = (id: string) =>
    getDimensionDisplayName(
      id,
      (dimensionId) => dimensions.find((d) => d.id === dimensionId)?.name,
    );

  const notChecked = notCheckedCount(groups);
  const reasons = (
    [
      { label: "Analysis error", ids: groups.analysisError, color: "red" },
      { label: "Not run", ids: groups.notRun },
    ] as { label: string; ids: string[]; color?: "red" }[]
  ).filter((r) => r.ids.length > 0);

  return (
    <Flex direction="column" gap="4">
      <Heading as="h3" size="sm" mb="0">
        Dimensions
      </Heading>
      {groups.checked.length > 0 && (
        <Flex direction="column" gap="2">
          <Text weight="medium" color="text-high">
            Checked{" "}
            <Text weight="regular" color="text-low">
              {groups.checked.length}
            </Text>
          </Text>
          <DimensionBadges ids={groups.checked} resolveName={resolveName} />
        </Flex>
      )}
      {notChecked > 0 && (
        <Flex direction="column" gap="2">
          <Text weight="medium" color="text-high">
            Not checked{" "}
            <Text weight="regular" color="text-low">
              {notChecked}
            </Text>
          </Text>
          {reasons.map((reason) => (
            <Flex key={reason.label} direction="column" gap="1">
              <Text size="sm" color="text-mid">
                {reason.label}
              </Text>
              <DimensionBadges
                ids={reason.ids}
                color={reason.color}
                resolveName={resolveName}
              />
            </Flex>
          ))}
        </Flex>
      )}
    </Flex>
  );
}

function ViewDimensions({ groups }: { groups: FindingsDimensionGroups }) {
  return (
    <Popover
      side="bottom"
      align="end"
      maxHeight={360}
      contentStyle={{ width: 320 }}
      trigger={<Link type="button">View dimensions</Link>}
      content={<DimensionsPopoverContent groups={groups} />}
    />
  );
}

export default function FindingsRunCallout({
  state,
}: {
  state: FindingsRunState;
}) {
  if (state.kind === "none") return null;

  if (state.kind === "running") {
    return (
      <Callout
        status="info"
        contentAlign="center"
        icon={<Spinner size="1" />}
        mx="3"
        mb="3"
      >
        {state.staleSince
          ? `Updating findings: showing findings from ${abbreviateAgo(
              state.staleSince,
            )} until every dimension is checked.`
          : "Updating findings: checking this experiment's pre-computed dimensions."}
      </Callout>
    );
  }

  // Nothing to list means an empty popover, so the link is not offered.
  const hasDimensions =
    state.groups.checked.length + notCheckedCount(state.groups) > 0;
  const action = hasDimensions ? (
    <ViewDimensions groups={state.groups} />
  ) : undefined;

  if (state.kind === "failed") {
    return (
      <Callout
        status="error"
        contentAlign="center"
        action={action}
        mx="3"
        mb="3"
      >
        {state.staleSince
          ? `Failed to update findings: showing findings from ${abbreviateAgo(
              state.staleSince,
            )}. They'll refresh with the next update.`
          : "Some dimensions couldn't be checked. They'll be retried on the next update."}
      </Callout>
    );
  }

  const checked = state.groups.checked.length;
  const notChecked = notCheckedCount(state.groups);

  return (
    <Callout
      status="info"
      contentAlign="center"
      action={action}
      dismissible
      // Keyed on the run, so dismissing this update's result does not hide the
      // next one.
      id={`findings-run-${state.snapshotId}`}
      mx="3"
      mb="3"
    >
      {state.kind === "empty"
        ? "No findings from the most recent update."
        : `Findings updated: ${plural(checked, "dimension")} checked${
            notChecked > 0 ? ` (${notChecked} not checked)` : ""
          }.`}
    </Callout>
  );
}
