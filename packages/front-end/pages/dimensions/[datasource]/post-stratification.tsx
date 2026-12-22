import { useRouter } from "next/router";
import DimensionConfigPageGate from "@/components/Dimensions/DimensionConfig/DimensionConfigPageGate";
import PostStratification from "@/components/Dimensions/DimensionConfig/PostStratification";
import LoadingOverlay from "@/components/LoadingOverlay";

export default function PostStratificationPage() {
  const { datasource } = useRouter().query;

  return (
    <DimensionConfigPageGate>
      {typeof datasource === "string" ? (
        <PostStratification datasourceId={datasource} />
      ) : (
        <LoadingOverlay />
      )}
    </DimensionConfigPageGate>
  );
}
