import { ReactNode } from "react";
import { useFeatureIsOn, useGrowthBook } from "@growthbook/growthbook-react";
import LoadingOverlay from "@/components/LoadingOverlay";
import { DIMENSION_CONFIG_FLAG } from "@/services/datasources";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";

export default function DimensionConfigPageGate({
  children,
}: {
  children: ReactNode;
}) {
  const enabled = useFeatureIsOn(DIMENSION_CONFIG_FLAG);
  const flagsReady = useGrowthBook()?.ready ?? false;

  if (enabled) return <>{children}</>;
  // The flag reads false until feature definitions load, as on a new tab
  if (!flagsReady) return <LoadingOverlay />;
  return (
    <div className="container-fluid pagecontents">
      <Callout status="info">
        This page isn&apos;t available.{" "}
        <Link href="/dimensions">Go to Dimensions</Link>
      </Callout>
    </div>
  );
}
