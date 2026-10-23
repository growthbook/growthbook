import { ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowRight } from "react-icons/pi";
import type { ReviewEngine } from "@/components/Notifications/types";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Button from "@/ui/Button";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import { reviewPath, statusColor, statusLabel } from "./utils";

// Review and publish live on /reviews; the entity page keeps editing and,
// for a draft nobody has been asked to review yet, the request flow.
export default function ReviewHandoff({
  engine,
  refKey,
  status,
  requestFlow,
}: {
  engine: ReviewEngine;
  refKey: string;
  status: string;
  requestFlow?: ReactNode;
}) {
  const [requesting, setRequesting] = useState(false);
  const isDraft = status === "draft";
  return (
    <Box pt="4">
      <Callout status="info" icon={null}>
        <Flex align="center" gap="3" wrap="wrap">
          <Badge
            label={statusLabel(status)}
            color={statusColor(status)}
            radius="small"
          />
          <span>
            {isDraft
              ? "Request a review here, then review and publish on the review page."
              : "Review and publish this draft on its review page."}
          </span>
          <Flex align="center" gap="3" ml="auto">
            {isDraft && requestFlow && !requesting && (
              <Button variant="outline" onClick={() => setRequesting(true)}>
                Request review
              </Button>
            )}
            <Link href={reviewPath(engine, refKey)}>
              <Flex align="center" gap="1">
                Open review <PiArrowRight />
              </Flex>
            </Link>
          </Flex>
        </Flex>
      </Callout>
      {requesting && requestFlow}
    </Box>
  );
}

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];

// Entity-page review tab: behind the notification center flag an active
// draft hands off to /reviews; everything else renders the tab as before.
export function ReviewTabGate({
  revision,
  children,
}: {
  revision: { id: string; status: string } | null;
  children: ReactNode;
}) {
  const enabled = useNotificationCenter();
  if (!enabled || !revision || !ACTIVE.includes(revision.status)) {
    return <>{children}</>;
  }
  return (
    <ReviewHandoff
      engine="generic"
      refKey={revision.id}
      status={revision.status}
      requestFlow={children}
    />
  );
}
