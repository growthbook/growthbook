import SegmentedControl from "@/ui/SegmentedControl";
import {
  SparsePatchBar,
  SparsePatchIndicator,
} from "@/components/Features/SparsePatchToggle";

// Heads the editor of a JSON value that merges onto the one it inherits: says
// the value is a patch, and switches the editor between its keys and all keys.
export default function DeepMergeBar({
  showAllKeys,
  setShowAllKeys,
  legend,
}: {
  showAllKeys: boolean;
  setShowAllKeys: (showAllKeys: boolean) => void;
  // The editor is marking the lines the patch changes.
  legend?: boolean;
}) {
  return (
    <SparsePatchBar
      legend={legend}
      status={
        <SparsePatchIndicator help="Only the keys you change are saved. Nested objects merge onto the inherited value; arrays and scalars replace it." />
      }
    >
      <SegmentedControl
        aria-label="Keys shown"
        size="sm"
        borderless
        value={showAllKeys ? "full" : "sparse"}
        setValue={(view) => setShowAllKeys(view === "full")}
        options={[
          { value: "sparse", label: "Sparse" },
          { value: "full", label: "Full" },
        ]}
      />
    </SparsePatchBar>
  );
}
