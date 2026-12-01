import { PiChartLine, PiTable } from "react-icons/pi";
import { useExplorerContext } from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import ExplorerViewSelector, {
  type ExplorerViewOption,
} from "./ExplorerViewSelector";

// The curve view also shows the cohort table below it.
const RETENTION_VIEW_ITEMS: ExplorerViewOption[] = [
  { value: "bar", label: "Retention curve", icon: PiChartLine },
  { value: "table", label: "Cohort table", icon: PiTable },
];

export default function RetentionGraphTypeSelector() {
  const { draftExploreState, changeChartType } = useExplorerContext();
  return (
    <ExplorerViewSelector
      items={RETENTION_VIEW_ITEMS}
      value={draftExploreState.chartType === "table" ? "table" : "bar"}
      onChange={(view) => changeChartType(view === "table" ? "table" : "line")}
    />
  );
}
