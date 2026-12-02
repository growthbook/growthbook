import HelperText from "@/ui/HelperText";

// A patch merges onto what it inherits, so a key deleted from the full view is
// still served. Said outright, since the editor no longer shows it.
export default function KeptKeysWarning({
  patch,
  source,
  keys,
}: {
  patch: string;
  source: string;
  keys: string[];
}) {
  if (!keys.length) return null;
  return (
    <HelperText status="warning" size="sm" mt="1">
      {patch} can&apos;t remove a key. Still served from the {source}:{" "}
      {keys.join(", ")}
    </HelperText>
  );
}
