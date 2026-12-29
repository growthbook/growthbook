import { ReactNode } from "react";
import { Box } from "@radix-ui/themes";
import { date } from "shared/dates";
import LoadingSpinner from "@/components/LoadingSpinner";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import { formatPreviewHeadline } from "@/components/QueryPreview/previewUtils";
import { PopulationSizeEstimate } from "@/components/Populations/populationSizeEstimate";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";

export default function PopulationSizeHeadline({
  estimate,
  calculating,
  error,
  children,
}: {
  estimate: PopulationSizeEstimate;
  calculating: boolean;
  error: string | null;
  /** Rendered under the date range of a calculated estimate. */
  children?: ReactNode;
}) {
  return (
    <Box minWidth="0">
      <Text as="div" color="text-mid">
        Members
      </Text>
      {error ? (
        <Callout status="error" size="sm">
          {error}
        </Callout>
      ) : estimate.type === "estimated" ? (
        <>
          <PreviewHeadline
            value={`About ${formatPreviewHeadline(estimate.members)}`}
            title={estimate.members.toLocaleString()}
          />
          <Text as="div" size="sm" color="text-mid">
            {date(estimate.computedFor.startDate, "UTC")} to{" "}
            {date(estimate.computedFor.endDate, "UTC")}
          </Text>
          {children}
        </>
      ) : calculating ? (
        <LoadingSpinner />
      ) : (
        <>
          <PreviewHeadline value="—" />
          <Text as="div" size="sm" color="text-mid">
            Not calculated yet. Select “Run query” or “Refresh” to calculate it.
          </Text>
        </>
      )}
    </Box>
  );
}
