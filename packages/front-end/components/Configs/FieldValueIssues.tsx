import HelperText from "@/ui/HelperText";

// A field value's schema issues, under its editor.
export default function FieldValueIssues({
  issues,
  blocking,
}: {
  issues: string[];
  blocking: boolean;
}) {
  return (
    <>
      {issues.map((issue) => (
        <HelperText
          key={issue}
          status={blocking ? "error" : "warning"}
          size="sm"
          mt="1"
        >
          {issue}
        </HelperText>
      ))}
    </>
  );
}
