import { MANAGED_WAREHOUSE_NO_EVENTS_MESSAGE } from "shared/util";
import { DocLink } from "@/components/DocLink";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";

export default function ManagedWarehouseNoEventsCallout({
  size = "md",
}: {
  size?: "sm" | "md";
}) {
  return (
    <Callout status="info" size={size}>
      <Text size={size}>
        {MANAGED_WAREHOUSE_NO_EVENTS_MESSAGE} Read{" "}
        <DocLink docSection="managedWarehouseTracking">our full docs</DocLink>{" "}
        with instructions on how to send events from your app to GrowthBook.
      </Text>
    </Callout>
  );
}
