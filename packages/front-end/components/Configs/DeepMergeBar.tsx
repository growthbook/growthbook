import {
  SparseFullControl,
  SparsePatchBar,
  SparsePatchIndicator,
} from "@/components/Features/SparsePatchToggle";

export default function DeepMergeBar({
  showAllKeys,
  setShowAllKeys,
  legend,
  blocked,
  help = "Only the keys you change are saved. Nested objects merge onto the inherited value; arrays and scalars replace it.",
}: {
  showAllKeys: boolean;
  setShowAllKeys: (showAllKeys: boolean) => void;
  // The editor is marking the lines the patch changes.
  legend?: boolean;
  blocked?: string;
  help?: string;
}) {
  return (
    <SparsePatchBar
      legend={legend}
      status={<SparsePatchIndicator help={help} />}
    >
      <SparseFullControl
        full={showAllKeys}
        setFull={setShowAllKeys}
        blocked={blocked}
      />
    </SparsePatchBar>
  );
}
