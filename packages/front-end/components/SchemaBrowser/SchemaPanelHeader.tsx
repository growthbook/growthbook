import { ReactNode } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import { PiArrowClockwise } from "react-icons/pi";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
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
  warning,
  fetching,
  disabled,
  onClick,
}: {
  label: string;
  dateUpdated: Date | string;
  /** Shown under the date, e.g. why the button is disabled. */
  warning?: string;
  fetching: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip
      side="top"
      content={
        <>
          {`Last Updated: ${new Date(dateUpdated).toLocaleString()}`}
          {warning ? (
            <Callout status="warning" size="sm" mt="2">
              {warning}
            </Callout>
          ) : null}
        </>
      }
    >
      {/* A disabled button fires no hover, so the tooltip sits on a wrapper. */}
      <span className={styles.refresh}>
        <IconButton
          type="button"
          variant="ghost"
          color="gray"
          size="1"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {fetching ? <LoadingSpinner /> : <PiArrowClockwise />}
        </IconButton>
      </span>
    </Tooltip>
  );
}
