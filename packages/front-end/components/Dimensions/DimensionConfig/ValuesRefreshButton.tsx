import { ComponentProps } from "react";
import { Flex } from "@radix-ui/themes";
import RunQueriesButton from "@/components/Queries/RunQueriesButton";
import Tooltip from "@/ui/Tooltip";
import { NO_REFRESH_PERMISSION, useValuesRefresh } from "./useValuesRefresh";

type Props = Pick<
  ComponentProps<typeof RunQueriesButton>,
  "cta" | "loadingText" | "radixVariant" | "minWidth"
> & {
  refresh: ReturnType<typeof useValuesRefresh>;
  canRefresh: boolean;
  tooltip?: string;
};

export default function ValuesRefreshButton({
  refresh: { run, refreshing, start, cancel },
  canRefresh,
  tooltip,
  cta = "Refresh",
  loadingText = "Refreshing",
  ...buttonProps
}: Props) {
  const content = !canRefresh
    ? NO_REFRESH_PERMISSION
    : refreshing
      ? undefined
      : tooltip;
  return (
    <Tooltip content={content} enabled={!!content}>
      <Flex display="inline-flex" tabIndex={canRefresh ? undefined : 0}>
        <RunQueriesButton
          {...buttonProps}
          cta={cta}
          loadingText={loadingText}
          icon="refresh"
          size="sm"
          model={{
            queries: refreshing
              ? [{ query: "", name: "values", status: "running" }]
              : [],
            runStarted: run?.runStarted,
          }}
          onSubmit={start}
          onCancel={cancel}
          canCancel={canRefresh}
          disabled={!canRefresh}
        />
      </Flex>
    </Tooltip>
  );
}
