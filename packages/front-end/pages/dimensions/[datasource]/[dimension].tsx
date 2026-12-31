import { useRouter } from "next/router";
import DimensionConfigPageGate from "@/components/Dimensions/DimensionConfig/DimensionConfigPageGate";
import DimensionDetail from "@/components/Dimensions/DimensionConfig/DimensionDetail";
import LoadingOverlay from "@/components/LoadingOverlay";

export default function DimensionDetailPage() {
  const { datasource, dimension } = useRouter().query;

  return (
    <DimensionConfigPageGate>
      {typeof datasource === "string" && typeof dimension === "string" ? (
        <DimensionDetail datasourceId={datasource} dimension={dimension} />
      ) : (
        <LoadingOverlay />
      )}
    </DimensionConfigPageGate>
  );
}
