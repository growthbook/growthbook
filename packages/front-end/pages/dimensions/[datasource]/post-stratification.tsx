import { useRouter } from "next/router";
import { useFeatureIsOn, useGrowthBook } from "@growthbook/growthbook-react";
import PostStratification from "@/components/Dimensions/DimensionConfig/PostStratification";
import LoadingOverlay from "@/components/LoadingOverlay";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import { DIMENSION_CONFIG_FLAG } from "@/services/datasources";

export default function PostStratificationPage() {
  const router = useRouter();
  const { datasource } = router.query;
  const newPage = useFeatureIsOn(DIMENSION_CONFIG_FLAG);
  const flagsReady = useGrowthBook()?.ready ?? false;

  // The flag reads false until feature definitions load, as on a new tab
  if (!newPage && !flagsReady) return <LoadingOverlay />;
  if (!newPage) {
    return (
      <div className="container-fluid pagecontents">
        <Callout status="info">
          This page isn&apos;t available.{" "}
          <Link href="/dimensions">Go to Dimensions</Link>
        </Callout>
      </div>
    );
  }
  if (typeof datasource !== "string") {
    return <LoadingOverlay />;
  }
  return <PostStratification datasourceId={datasource} />;
}
