import { ReactNode } from "react";
import { Box } from "@radix-ui/themes";
import { date } from "shared/dates";
import LoadingSpinner from "@/components/LoadingSpinner";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import { formatPreviewHeadline } from "@/components/QueryPreview/previewUtils";
import { PopulationSizeEstimate } from "@/components/Populations/populationSizeEstimate";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";

function EstimateBody({
  estimate,
  noMembersText,
  children,
}: {
  estimate: PopulationSizeEstimate;
  noMembersText?: string;
  children?: ReactNode;
}) {
  switch (estimate.type) {
    case "failed":
      return (
        <Callout status="error" size="sm">
          Couldn’t calculate the total members. {estimate.message}
        </Callout>
      );
    case "calculating":
      return <LoadingSpinner />;
    case "notCalculated":
      return (
        <>
          <PreviewHeadline value="—" />
          <Text as="div" size="sm" color="text-mid">
            Not calculated yet. Select “Run query” or “Refresh” to calculate it.
          </Text>
        </>
      );
    case "estimated":
      return (
        <>
          <PreviewHeadline
            value={`About ${formatPreviewHeadline(estimate.members)}`}
            title={estimate.members.toLocaleString()}
          />
          <Text as="div" size="sm" color="text-mid">
            {date(estimate.computedFor.startDate, "UTC")} to{" "}
            {date(estimate.computedFor.endDate, "UTC")}
          </Text>
          {estimate.members === 0 && noMembersText !== undefined && (
            <Text as="div" size="sm" color="text-mid">
              {noMembersText}
            </Text>
          )}
          {children}
        </>
      );
  }
}

export default function PopulationSizeHeadline({
  estimate,
  noMembersText,
  children,
}: {
  estimate: PopulationSizeEstimate;
  /** Shown when the estimate is zero members. */
  noMembersText?: string;
  /** Rendered under the date range of a calculated estimate. */
  children?: ReactNode;
}) {
  return (
    <Box minWidth="0">
      <Text as="div" color="text-mid">
        Members
      </Text>
      <EstimateBody estimate={estimate} noMembersText={noMembersText}>
        {children}
      </EstimateBody>
    </Box>
  );
}
