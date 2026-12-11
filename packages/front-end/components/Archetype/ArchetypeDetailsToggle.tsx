import SegmentedControl from "@/ui/SegmentedControl";

/** Shows every cell's matched rule and log inline, or keeps them behind each cell's Details link. */
export default function ArchetypeDetailsToggle({
  showDetails,
  setShowDetails,
}: {
  showDetails: boolean;
  setShowDetails: (show: boolean) => void;
}) {
  return (
    <SegmentedControl
      size="sm"
      aria-label="View"
      value={showDetails ? "show" : "hide"}
      setValue={(v) => setShowDetails(v === "show")}
      options={[
        { value: "hide", label: "Results" },
        { value: "show", label: "Evaluation details" },
      ]}
    />
  );
}
