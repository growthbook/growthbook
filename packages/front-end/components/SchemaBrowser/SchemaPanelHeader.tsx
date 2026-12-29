import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowClockwise, PiArrowLeft } from "react-icons/pi";
import LoadingSpinner from "@/components/LoadingSpinner";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import SchemaIconButton from "./SchemaIconButton";

export default function SchemaPanelHeader({
  icon,
  title,
  actions,
  onBack,
}: {
  icon: ReactNode;
  title: string;
  actions?: ReactNode;
  /** Shows a back button in place of the icon. */
  onBack?: () => void;
}) {
  return (
    <Flex align="center" gap="2" minHeight="var(--space-5)">
      {onBack ? (
        <SchemaIconButton
          label="Back to tables"
          tooltip="Back to tables"
          color="gray"
          onClick={onBack}
        >
          <PiArrowLeft />
        </SchemaIconButton>
      ) : (
        <Text color="text-low">{icon}</Text>
      )}
      <TruncatedText text={title} weight="semibold" />
      {actions ? (
        <Flex align="center" flexShrink="0" ml="auto">
          {actions}
        </Flex>
      ) : null}
    </Flex>
  );
}

export function SchemaRefreshButton({
  label,
  dateUpdated,
  blockedReason,
  fetching,
  onClick,
}: {
  label: string;
  dateUpdated: Date | string;
  /** Why this user can't refresh. Disables the button and shows under the date. */
  blockedReason?: string;
  fetching: boolean;
  onClick: () => void;
}) {
  return (
    <SchemaIconButton
      label={label}
      color="gray"
      disabled={fetching || !!blockedReason}
      onClick={onClick}
      tooltip={
        <>
          {`Last Updated: ${new Date(dateUpdated).toLocaleString()}`}
          {/* Plain text: a callout's colors are made for the page, not for the
              tooltip's inverted surface. */}
          {blockedReason ? <Box mt="1">{blockedReason}</Box> : null}
        </>
      }
    >
      {fetching ? <LoadingSpinner /> : <PiArrowClockwise />}
    </SchemaIconButton>
  );
}
