import type { ExplorationConfig, RetentionType } from "shared/validators";
import { Select, SelectGroup, SelectItem, SelectLabel } from "@/ui/Select";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";

const RETENTION_TYPE_LABELS: Record<RetentionType, string> = {
  exact: "Active in period",
  unbounded: "Active in or after period",
};

// Results carry both counts, so switching never re-runs the query.
export default function RetentionTypeSelector() {
  const { draftExploreState, setDraftExploreState } = useExplorerContext();
  if (draftExploreState.dataset?.type !== "retention") return null;

  return (
    <Select
      size="md"
      value={draftExploreState.dataset.retentionType ?? "exact"}
      setValue={(value) =>
        setDraftExploreState((prev) => {
          if (prev.dataset?.type !== "retention") return prev;
          return {
            ...prev,
            dataset: { ...prev.dataset, retentionType: value as RetentionType },
          } as ExplorationConfig;
        })
      }
    >
      <SelectGroup>
        <SelectLabel>Count as retained when</SelectLabel>
        {(Object.keys(RETENTION_TYPE_LABELS) as RetentionType[]).map((type) => (
          <SelectItem key={type} value={type}>
            {RETENTION_TYPE_LABELS[type]}
          </SelectItem>
        ))}
      </SelectGroup>
    </Select>
  );
}
