import {
  SparseFullControl,
  SparsePatchBar,
  SparsePatchIndicator,
} from "@/components/Features/SparsePatchToggle";

// Text that doesn't parse stays in its view: the other can't show it.
export const VIEW_SWITCH_BLOCKED = "Fix the error below to switch views.";

export default function DeepMergeBar({
  showAllKeys,
  setShowAllKeys,
  legend,
  blocked,
  label,
  help = "Only the keys you change are saved. Nested objects merge onto the inherited value; arrays and scalars replace it.",
}: {
  showAllKeys: boolean;
  setShowAllKeys: (showAllKeys: boolean) => void;
  // The editor is marking the lines the patch changes.
  legend?: boolean;
  blocked?: string;
  label?: string;
  help?: string;
}) {
  return (
    <SparsePatchBar
      legend={legend}
      status={<SparsePatchIndicator label={label} help={help} />}
    >
      <SparseFullControl
        full={showAllKeys}
        setFull={setShowAllKeys}
        blocked={blocked}
      />
    </SparsePatchBar>
  );
}
