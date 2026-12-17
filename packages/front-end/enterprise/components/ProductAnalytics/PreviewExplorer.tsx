import { ReactNode, useEffect } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiArrowClockwise } from "react-icons/pi";
import { abbreviateAgo, datetime } from "shared/dates";
import { DEFAULT_EXPLORE_STATE } from "shared/enterprise";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import LoadingSpinner from "@/components/LoadingSpinner";
import PreviewEmptyState from "@/components/QueryPreview/PreviewEmptyState";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { ExplorerProvider, useExplorerContext } from "./ExplorerContext";
import styles from "./PreviewExplorer.module.scss";

const EMPTY_CONFIG: ExplorationConfig = {
  ...DEFAULT_EXPLORE_STATE,
  type: "metric",
  dataset: { type: "metric", values: [] },
};

type PreviewExplorerProps = {
  /** Null while the definition is incomplete; only the footer is interactive. */
  config: ExplorationConfig | null;
  /** Runs the query whenever `config` changes, instead of only reading cache. */
  autoRun?: boolean;
  trackingSource: string;
  /** Rendered above the chart. */
  controls?: ReactNode;
  /** Rendered under the chart, such as how it differs from experiments. */
  note?: ReactNode;
  emptyDescription: string;
  /** Empty-state copy when `config` is null. Defaults to `emptyDescription`. */
  incompleteDescription?: string;
  warehouseUnavailableText: string;
  /** False hides a result that says nothing about the current draft. */
  isRelevantResult?: (submitted: ExplorationConfig) => boolean;
  /** Called only when a result is available to render. */
  renderChart: (state: {
    exploration: ProductAnalyticsExploration;
    submittedExploreState: ExplorationConfig;
  }) => ReactNode;
};

// The divider and spacing above a preview's run/refresh controls.
export function PreviewFooter({ children }: { children: ReactNode }) {
  return <Box className={styles.footer}>{children}</Box>;
}

// The preview frame when it can't run at all; `children` says why, under the
// disabled button.
export function DisabledPreview({
  description,
  children,
}: {
  description: string;
  children?: ReactNode;
}) {
  return (
    <Flex direction="column" gap="3">
      <PreviewEmptyState description={description} />
      <PreviewFooter>
        <Flex direction="column" align="end" gap="2">
          <Button disabled>Run query</Button>
          {children}
        </Flex>
      </PreviewFooter>
    </Flex>
  );
}

export default function PreviewExplorer(props: PreviewExplorerProps) {
  return (
    <ExplorerProvider
      mode={props.autoRun ? "auto-preview" : "passive-preview"}
      initialConfig={props.config ?? EMPTY_CONFIG}
      queryEnabled={props.config !== null}
      trackingSource={props.trackingSource}
    >
      <PreviewBody {...props} />
    </ExplorerProvider>
  );
}

function PreviewBody({
  config,
  controls,
  note,
  emptyDescription,
  incompleteDescription,
  warehouseUnavailableText,
  isRelevantResult = () => true,
  renderChart,
}: PreviewExplorerProps) {
  const {
    exploration,
    submittedExploreState,
    loading,
    error,
    isSubmittable,
    managedWarehouseUnavailable,
    handleSubmit,
    setDraftExploreState,
    isStale,
    needsFetch,
  } = useExplorerContext();
  useEffect(() => {
    if (config) setDraftExploreState(config);
  }, [config, setDraftExploreState]);
  const irrelevant =
    !!submittedExploreState && !isRelevantResult(submittedExploreState);
  const stale = !!exploration && (!config || isStale || needsFetch);
  // A stale empty result says nothing about the draft, so the draft reads as
  // never run instead.
  const result =
    irrelevant ||
    (stale &&
      !exploration.result?.rows?.some(
        (row) => row.values?.length || row.steps?.length || row.journey,
      ))
      ? null
      : exploration;
  const outdated = stale && !!result;
  const current = !!result && !outdated;
  const disabled = loading || !config || !isSubmittable;

  if (managedWarehouseUnavailable) {
    return (
      <PreviewEmptyState
        title="Preview not available yet"
        description={warehouseUnavailableText}
        placeholder={false}
      />
    );
  }

  return (
    <Flex direction="column" gap="3" minHeight="0" aria-busy={loading}>
      {(config || result) && controls}
      {error && !loading && !irrelevant ? (
        <Callout status="error" size="sm">
          {error}
        </Callout>
      ) : loading && !result ? (
        <Flex p="4" align="center" justify="center">
          <LoadingSpinner />
        </Flex>
      ) : result ? (
        renderChart({
          exploration: result,
          // Label the result with the config that produced it, never the draft.
          submittedExploreState: submittedExploreState ?? result.config,
        })
      ) : (
        <PreviewEmptyState
          description={
            config
              ? emptyDescription
              : (incompleteDescription ?? emptyDescription)
          }
        />
      )}
      {note}
      <PreviewFooter>
        <Flex justify="between" align="center" gap="3">
          <Flex direction="column" minWidth="0">
            {outdated ? (
              <HelperText status="warning" size="sm">
                {config
                  ? "Chart doesn't reflect your changes"
                  : "Definition incomplete"}
              </HelperText>
            ) : null}
            {current ? (
              <Tooltip content={datetime(result.dateUpdated)}>
                <Text size="sm" color="text-mid">
                  Updated {abbreviateAgo(result.dateUpdated)}
                </Text>
              </Tooltip>
            ) : null}
          </Flex>
          {current ? (
            // Once results are current, re-running is a quiet refresh.
            <Button
              variant="ghost"
              icon={<PiArrowClockwise />}
              disabled={disabled}
              onClick={() => handleSubmit({ force: true })}
            >
              {loading ? "Refreshing…" : "Refresh"}
            </Button>
          ) : (
            <Button
              disabled={disabled}
              loading={loading}
              onClick={() => handleSubmit()}
            >
              Run query
            </Button>
          )}
        </Flex>
      </PreviewFooter>
    </Flex>
  );
}
