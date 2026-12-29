import { useContext } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import { PiFileSqlLight, PiWarningFill } from "react-icons/pi";
import ViewAsyncQueriesButton from "@/components/Queries/ViewAsyncQueriesButton";
import Tooltip from "@/ui/Tooltip";
import Badge from "@/ui/Badge";
import Button, { Props as ButtonProps } from "@/ui/Button";
import Text, { TextProps } from "@/ui/Text";
import { DashboardSnapshotContext } from "@/enterprise/components/Dashboards/DashboardSnapshotProvider";

interface Props {
  className?: string;
  size?: TextProps["size"];
  weight?: TextProps["weight"];
  buttonProps?: Partial<ButtonProps>;
  hideQueryCount?: boolean;
  iconOnly?: boolean;
}

export default function DashboardViewQueriesButton({
  className,
  size = "md",
  weight = "semibold",
  buttonProps = {},
  hideQueryCount = false,
  iconOnly = false,
}: Props) {
  const {
    allQueries,
    viewableQueryIds,
    savedQueriesMap,
    snapshotError,
    refreshStatus,
  } = useContext(DashboardSnapshotContext);
  const savedQueryIds = [...savedQueriesMap.keys()];
  const count = viewableQueryIds.length + savedQueryIds.length;
  const buttonLabel =
    refreshStatus === "failed" ? "View failed queries" : "View queries";
  const hiddenReason =
    count === 0 && allQueries.length > 0
      ? "You can't access these queries, so their details are hidden."
      : undefined;
  return (
    <ViewAsyncQueriesButton
      ctaComponent={(onClick) => (
        <Tooltip
          content={hiddenReason ?? buttonLabel}
          enabled={iconOnly || !!hiddenReason}
          side="top"
        >
          <span
            tabIndex={hiddenReason ? 0 : undefined}
            aria-label={hiddenReason}
          >
            {iconOnly ? (
              <IconButton
                disabled={count === 0}
                onClick={onClick}
                className={className}
                variant={buttonProps.variant ?? "ghost"}
                // A failed refresh always wins; otherwise the caller picks the
                // accent (the icon inherits it via currentColor).
                color={
                  refreshStatus === "failed"
                    ? "red"
                    : buttonProps.color === "inherit"
                      ? undefined
                      : (buttonProps.color ?? "gray")
                }
                size="2"
                aria-label={buttonProps["aria-label"] ?? buttonLabel}
              >
                {refreshStatus === "failed" ? (
                  <PiWarningFill aria-hidden />
                ) : (
                  <PiFileSqlLight aria-hidden size={18} />
                )}
              </IconButton>
            ) : (
              <Button
                disabled={count === 0}
                onClick={onClick}
                className={className}
                variant="ghost"
                style={{
                  color:
                    refreshStatus === "failed" ? "var(--red-11)" : undefined,
                }}
                title={hiddenReason ? undefined : buttonLabel}
                aria-label={buttonProps["aria-label"] ?? buttonLabel}
                {...buttonProps}
              >
                <Flex align="center" justify="between">
                  <Text weight={weight} size={size}>
                    {buttonLabel}
                  </Text>
                  {refreshStatus === "failed" ? (
                    <PiWarningFill />
                  ) : !hideQueryCount ? (
                    <Badge
                      ml="1"
                      label={count.toString()}
                      variant="soft"
                      radius="full"
                    />
                  ) : null}
                </Flex>
              </Button>
            )}
          </span>
        </Tooltip>
      )}
      error={snapshotError}
      queries={viewableQueryIds}
      savedQueries={savedQueryIds}
      icon={null}
      status={refreshStatus}
      hideQueryCount
    />
  );
}
