import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import LoadingOverlay from "@/components/LoadingOverlay";
import FactTableDetailsPage from "@/components/FactTables/FactTableDetailsPage";
import useFactTableDetailsPage from "@/hooks/useFactTableDetailsPage";

export default function FactTablePage() {
  const page = useFactTableDetailsPage();

  if (page.status === "loading") return <LoadingOverlay />;
  if (page.status === "missing") {
    return (
      <Callout status="error">
        Could not find the requested Fact Table.{" "}
        <Link href="/fact-tables">Back to all Fact Tables</Link>
      </Callout>
    );
  }
  // Keyed so table-bound state (value counts, samples, tabs) resets when
  // navigating between fact tables
  return <FactTableDetailsPage key={page.factTable.id} page={page} />;
}
