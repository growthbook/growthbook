import { useEffect } from "react";
import { useRouter } from "next/router";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import DimensionDetail from "@/components/Dimensions/DimensionConfig/DimensionDetail";
import LoadingOverlay from "@/components/LoadingOverlay";
import { DIMENSION_CONFIG_FLAG } from "@/services/datasources";

export default function DimensionDetailPage() {
  const router = useRouter();
  const { datasource, dimension } = router.query;
  const newPage = useFeatureIsOn(DIMENSION_CONFIG_FLAG);

  useEffect(() => {
    if (!newPage) router.replace("/dimensions");
  }, [newPage, router]);

  if (
    !newPage ||
    typeof datasource !== "string" ||
    typeof dimension !== "string"
  ) {
    return <LoadingOverlay />;
  }
  return <DimensionDetail datasourceId={datasource} dimension={dimension} />;
}
