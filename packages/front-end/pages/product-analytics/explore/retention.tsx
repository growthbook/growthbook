import ExplorerPage from "@/enterprise/components/ProductAnalytics/ExplorerPage";

export default function RetentionExplorePage() {
  return (
    <ExplorerPage type="retention" breadcrumb={[{ display: "Retention" }]} />
  );
}

RetentionExplorePage.noPageWrapper = true;
