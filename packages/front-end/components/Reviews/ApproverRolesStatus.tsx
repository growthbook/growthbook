import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";

// Stands in for the approval band until reviewers' roles are known.
export default function ApproverRolesStatus({
  status,
  onRetry,
}: {
  status: "loading" | "error";
  onRetry: () => void;
}) {
  if (status === "loading") {
    return (
      <div role="status">
        <Text size="sm" color="text-mid">
          Checking reviewers&apos; access…
        </Text>
      </div>
    );
  }
  return (
    <Callout
      status="error"
      contentAlign="center"
      action={
        <Button variant="ghost" size="sm" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      Reviewer roles could not be loaded, so this draft can&apos;t be published
      yet.
    </Callout>
  );
}
