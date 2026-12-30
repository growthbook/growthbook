import { Flex } from "@radix-ui/themes";
import { format } from "date-fns";
import { PiClockFill, PiLock } from "react-icons/pi";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import NoticeBanner from "@/components/Reviews/NoticeBanner";
import publishStyles from "@/components/Reviews/PublishCard.module.scss";

function lockTargets(lockEdits: boolean, lockOthers: boolean, noun: string) {
  if (lockOthers && lockEdits) {
    return `this draft and other drafts of this ${noun}`;
  }
  if (lockOthers) return `other drafts of this ${noun}`;
  return lockEdits ? "this draft" : "";
}

// A saved publish date, read-only. Everyone sees it; only those who can act on
// it get its buttons.
export default function ScheduledPublishSummary({
  revision,
  lockActive,
  awaitingApproval,
  entityNoun,
  armedByAdmin,
  onCancel,
  onChange,
  disabled,
  layout,
}: {
  revision: {
    scheduledPublishAt?: Date | string | null;
    scheduledPublishLockEdits?: boolean;
    scheduledPublishLockOthers?: boolean;
    scheduledPublishLastError?: string;
  };
  lockActive: boolean;
  awaitingApproval: boolean;
  entityNoun: string;
  armedByAdmin: boolean;
  onCancel?: () => void | Promise<void>;
  onChange?: () => void;
  disabled?: boolean;
  // A line among the publish options, the same in fewer words for a tight
  // popover, or framed on its own.
  layout: "line" | "short" | "framed";
}) {
  const locks = lockTargets(
    !!revision.scheduledPublishLockEdits,
    !!revision.scheduledPublishLockOthers,
    entityNoun,
  );
  const size = layout === "framed" ? undefined : "sm";
  return (
    <NoticeBanner
      compact={layout !== "framed"}
      icon={<PiClockFill />}
      iconColor="violet"
      title={layout === "short" ? "Scheduled" : "Scheduled to publish"}
      body={
        <>
          {format(new Date(revision.scheduledPublishAt as Date), "PPp")}
          {awaitingApproval ? " · pending approval" : ""}
          {armedByAdmin ? " · bypasses approval" : ""}
        </>
      }
      footer={
        <>
          {locks && (
            <HelperText status="warning" size="sm" icon={<PiLock />} mt="2">
              {lockActive ? "Locks " : "Will lock "}
              {locks}
            </HelperText>
          )}
          {revision.scheduledPublishLastError && (
            <HelperText status="error" size="sm" mt="2">
              Publish is stuck and keeps retrying:{" "}
              {revision.scheduledPublishLastError}
            </HelperText>
          )}
        </>
      }
      action={
        onCancel || onChange ? (
          <Flex
            gap="3"
            align="center"
            className={
              layout === "framed" ? undefined : publishStyles.scheduleActions
            }
          >
            {onChange && (
              <Button
                variant="outline"
                size={size}
                disabled={disabled}
                onClick={onChange}
              >
                Change
              </Button>
            )}
            {onCancel && (
              <Button
                variant="outline"
                color="red"
                size={size}
                disabled={disabled}
                onClick={onCancel}
              >
                {layout === "short" ? "Cancel" : "Cancel schedule"}
              </Button>
            )}
          </Flex>
        ) : undefined
      }
    />
  );
}
