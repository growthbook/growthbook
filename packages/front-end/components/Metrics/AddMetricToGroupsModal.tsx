import { useState } from "react";
import { canAddMetricToGroup } from "shared/metricGroupMembership";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import MultiSelectField from "@/ui/MultiSelectField";
import Text from "@/ui/Text";
import type { MetricTableItem } from "./MetricsList";

export default function AddMetricToGroupsModal({
  metric,
  close,
}: {
  metric: Pick<MetricTableItem, "id" | "datasource" | "projects" | "archived">;
  close: () => void;
}) {
  const { apiCall } = useAuth();
  const { metricGroups, mutateDefinitions } = useDefinitions();
  const [selected, setSelected] = useState<string[]>([]);
  const options = metricGroups
    .filter(
      (group) =>
        canAddMetricToGroup(metric, group) &&
        !group.metrics.includes(metric.id),
    )
    .map((group) => ({ value: group.id, label: group.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const groupsToAdd = options.filter(({ value }) => selected.includes(value));

  return (
    <ModalStandard
      trackingEventModalType=""
      header="Add to Metric Groups"
      open={true}
      close={close}
      cta="Add metric"
      ctaEnabled={groupsToAdd.length > 0}
      submit={async () => {
        const results = await Promise.allSettled(
          groupsToAdd.map(({ value }) =>
            apiCall(
              `/metric-group/${encodeURIComponent(value)}/add/${encodeURIComponent(metric.id)}`,
              {
                method: "PUT",
              },
            ),
          ),
        );
        const failed = groupsToAdd.filter(
          (_, i) => results[i].status === "rejected",
        );
        setSelected(failed.map(({ value }) => value));
        await mutateDefinitions();
        if (failed.length) {
          throw new Error(
            `Couldn't add the metric to: ${failed.map(({ label }) => label).join(", ")}. Try again.`,
          );
        }
      }}
    >
      {options.length ? (
        <MultiSelectField
          label="Metric Groups"
          placeholder="Select Metric Groups"
          options={options}
          value={groupsToAdd.map(({ value }) => value)}
          onChange={setSelected}
        />
      ) : (
        <Text>No eligible Metric Groups to add this metric to.</Text>
      )}
    </ModalStandard>
  );
}
