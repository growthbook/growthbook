import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import React from "react";
import { Box } from "@radix-ui/themes";
import LoadingOverlay from "@/components/LoadingOverlay";
import AssignmentTester from "@/components/Archetype/AssignmentTester";
import { useUser } from "@/services/UserContext";
import PremiumEmptyState from "@/components/PremiumEmptyState";
import { docUrl } from "@/components/DocLink";

export default function FeatureTest({
  baseFeature,
  feature,
  revision,
  version,
  experiments,
}: {
  baseFeature: FeatureInterface;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface | null;
  version: number | null;
  experiments?: ExperimentInterfaceStringDates[];
}) {
  const { hasCommercialFeature } = useUser();

  const hasSimulateFeature = hasCommercialFeature("simulate");
  const hasArchetypeFeature = hasCommercialFeature("archetypes");

  if (!baseFeature || !feature || !revision) {
    return <LoadingOverlay />;
  }
  const currentVersion = version || baseFeature.version;

  if (!hasSimulateFeature && !hasArchetypeFeature) {
    return (
      <Box className="contents container-fluid pagecontents">
        <PremiumEmptyState
          commercialFeature={"simulate"}
          title={"Feature Testing"}
          description={
            "Feature allows you to see how your rules will apply to users based on their attributes. Upgrade to unlock this feature."
          }
          learnMoreLink={docUrl("testingRules")}
        />
      </Box>
    );
  }
  return (
    <>
      <Box className="contents container-fluid pagecontents">
        <AssignmentTester
          feature={feature}
          version={currentVersion}
          project={feature.project}
          experiments={experiments}
        />
      </Box>
    </>
  );
}
