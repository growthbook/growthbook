import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiArrowClockwise } from "react-icons/pi";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import SchemaIconButton from "./SchemaIconButton";
import styles from "./SchemaBrowserSqlActions.module.scss";

export default function SchemaPanelHeader({
  icon,
  title,
  actions,
}: {
  icon: ReactNode;
  title: string;
  actions?: ReactNode;
}) {
  return (
    <Flex align="center" className={styles.panelHeader}>
      <Text color="text-low">{icon}</Text>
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
          {blockedReason ? (
            <Callout status="warning" size="sm" mt="2">
              {blockedReason}
            </Callout>
          ) : null}
        </>
      }
    >
      {fetching ? <LoadingSpinner /> : <PiArrowClockwise />}
    </SchemaIconButton>
  );
}
