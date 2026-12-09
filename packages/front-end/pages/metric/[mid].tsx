import { useRouter } from "next/router";
import React, { Fragment, ReactElement, ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useForm, useWatch } from "react-hook-form";
import get from "lodash/get";
import isEqual from "lodash/isEqual";
import pick from "lodash/pick";
import { MetricInterface } from "shared/types/metric";
import { IdeaInterface } from "shared/types/idea";
import { abbreviateAgo, datetime } from "shared/dates";
import { validateCappingSettingsValueEntered } from "shared/validators";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Metadata from "@/ui/Metadata";
import Switch from "@/ui/Switch";
import Tooltip from "@/ui/Tooltip";
import HelperText from "@/ui/HelperText";
import ConfirmDialog from "@/ui/ConfirmDialog";
import useUnsavedChangesGuard from "@/hooks/useUnsavedChangesGuard";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import { TabsTrigger } from "@/ui/Tabs";
import useApi from "@/hooks/useApi";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useAuth } from "@/services/auth";
import { withViewTransition } from "@/services/viewTransition";
import { getMetricFormatter } from "@/services/metrics";
import {
  metricFormPayload,
  MetricSettingsFormValues,
  metricSettingsFormValues,
  validateQuerySettings,
} from "@/components/Metrics/MetricForm";
import LegacyMetricSections, {
  LEGACY_METRIC_CHANGES,
} from "@/components/Metrics/LegacyMetricSections";
import HistoryTable from "@/components/HistoryTable";
import DateGraph from "@/components/Metrics/DateGraph";
import RunQueriesButton, {
  getQueryStatus,
} from "@/components/Queries/RunQueriesButton";
import ViewAsyncQueriesButton from "@/components/Queries/ViewAsyncQueriesButton";
import { useDefinitions } from "@/services/DefinitionsContext";
import PickSegmentModal from "@/components/Segments/PickSegmentModal";
import EditTagsForm from "@/components/Tags/EditTagsForm";
import EditOwnerModal from "@/components/Owner/EditOwnerModal";
import EditProjectsForm from "@/components/Projects/EditProjectsForm";
import AIRichTextField from "@/components/Markdown/AIRichTextField";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import { useCurrency } from "@/hooks/useCurrency";
import PageHead from "@/components/Layout/PageHead";
import { ReplacedByCallout } from "@/components/Metrics/MetricReplacement";
import { OfficialBadge } from "@/components/Metrics/MetricName";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import CustomMarkdown from "@/components/Markdown/CustomMarkdown";
import MetricExperiments from "@/components/MetricExperiments/MetricExperiments";
import { MetricModal } from "@/components/FactTables/NewMetricModal";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import DetailsPanel, {
  DetailsPanelLayout,
  PanelSection,
  useDetailsPanel,
} from "@/components/DetailsPanel";
import {
  OwnerField,
  PanelEditButton,
  PanelText,
  ProjectsField,
  TagsField,
} from "@/components/DetailsPanelFields";
import {
  DetailsPageActions,
  DetailsPageMenu,
  DetailsPageTabs,
  DetailsPageTitleBar,
} from "@/components/Layout/DetailsPageHeader";
import SetupFieldRow, {
  InfoTip,
} from "@/components/Experiment/TabbedPage/SetupFieldRow";
import ExperimentTextValue from "@/components/Experiment/TabbedPage/ExperimentTextValue";
import QuickEditButton, {
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import StagedEditsBar, {
  EDITS_BLOCKED_REASON,
} from "@/components/StagedEdits/StagedEditsBar";
import {
  StagedChange,
  StagedChangesPopover,
} from "@/components/StagedEdits/StagedChanges";
import {
  pickPaths,
  restorePaths,
  UnsavedChangesProvider,
} from "@/components/FactTables/MetricEditor/metricChanges";
import {
  Muted,
  PageSection,
} from "@/components/FactTables/MetricEditor/cardLayout";
import PreviewEmptyState from "@/components/QueryPreview/PreviewEmptyState";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import RevisionStatusBarView, {
  useRevisionStatusBarHeight,
} from "@/components/Reviews/RevisionStatusBarView";
import { useTabsBottom } from "@/components/Layout/pageTopOffset";
import { docSections, docsOrigin } from "@/components/docSections";
import { PREVIEW_RAIL_WIDTH } from "@/components/FactTables/MetricEditor/PreviewPanel";
import { PreviewFooter } from "@/enterprise/components/ProductAnalytics/PreviewExplorer";
import { useSuggestMetricDescription } from "@/components/FactTables/MetricEditor/useSuggestMetricDescription";
import { goToField } from "@/components/FactTables/MetricEditor/goToField";

type RailEdit = "tags" | "projects" | "owner" | "segment";

// As tall as the preview's placeholder bars.
const GRAPH_HEIGHT = 160;

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// A daily chart's title, its explanation, and its smoothing switch.
function GraphHeader({
  title,
  tip,
  id,
  smoothed,
  setSmoothed,
}: {
  title: string;
  tip: ReactNode;
  id: string;
  smoothed: boolean;
  setSmoothed: (smoothed: boolean) => void;
}) {
  return (
    <Flex align="center" justify="between" gap="3" mt="3" mb="1">
      <Flex align="center" gap="1">
        <Text weight="medium">{title}</Text>
        <InfoTip content={tip} />
      </Flex>
      <Switch
        id={id}
        size="sm"
        label="7-day smoothing"
        value={smoothed}
        onChange={setSmoothed}
      />
    </Flex>
  );
}

// Another metric gets a fresh page, so an open edit can't carry over to it.
export default function MetricPage() {
  const { mid } = useRouter().query;
  return <MetricPageContent key={String(mid)} />;
}

function MetricPageContent() {
  const router = useRouter();
  const { mid } = router.query;
  const permissionsUtil = usePermissionsUtil();
  const displayCurrency = useCurrency();
  const { apiCall } = useAuth();
  const {
    mutateDefinitions,
    getDatasourceById,
    getSegmentById,
    metrics,
    segments,
  } = useDefinitions();
  const settings = useOrgSettings();
  const suggestDescription = useSuggestMetricDescription(
    typeof mid === "string" ? mid : null,
  );

  // Details: the description alone, from its pencil. Full: everything.
  const [editMode, setEditMode] = useState<"details" | "full" | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [baseline, setBaseline] = useState<MetricSettingsFormValues | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);
  const form = useForm<MetricSettingsFormValues>();
  const [duplicateModalOpen, setDuplicateModalOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [auditModal, setAuditModal] = useState(false);
  const [railEdit, setRailEdit] = useState<RailEdit | null>(null);
  const [smoothByAvg, setSmoothByAvg] = useLocalStorage<"day" | "week">(
    "metric_smoothBy_avg",
    "day",
  );
  const [smoothBySum, setSmoothBySum] = useLocalStorage<"day" | "week">(
    "metric_smoothBy_sum",
    "day",
  );
  const [hoverDate, setHoverDate] = useState<number | null>(null);

  const [tab, setTab] = useLocalStorage<string | null>(
    `metricTabbedPageTab__${mid}`,
    "overview",
  );
  const activeTab = tab === "experiments" ? "experiments" : "overview";
  const details = useDetailsPanel({
    openKey: "metricDetailsOpen",
    widthKey: "metricDetailsWidth",
    defaultWidth: PREVIEW_RAIL_WIDTH,
    tab: activeTab,
    homeTab: "overview",
  });

  const tabsBottom = useTabsBottom();
  const [setRibbonEl, ribbonHeight] = useRevisionStatusBarHeight();

  const { data, error, mutate } = useApi<{
    metric: MetricInterface;
  }>(`/metric/${mid}`);

  const orgMetricDefaults = useOrganizationMetricDefaults();
  const values = useWatch({ control: form.control });
  const changed = (...paths: string[]) =>
    !!baseline &&
    paths.some((path) => !isEqual(get(values, path), get(baseline, path)));
  const changes = LEGACY_METRIC_CHANGES.filter((c) => changed(...c.paths));
  // The preview runs the saved metric, so these leave it out of date.
  const previewStale = changes.some((c) =>
    ["Type", "Query", "Identifier types"].includes(c.label),
  );
  const stopEditing = () =>
    withViewTransition(() => {
      setEditMode(null);
      setBaseline(null);
    });
  const navigationGuard = useUnsavedChangesGuard(
    changes.length > 0,
    stopEditing,
  );

  if (error) {
    return <Callout status="error">{error.message}</Callout>;
  }
  if (!data) {
    return <LoadingOverlay />;
  }

  const metric = data.metric;
  const canDuplicateMetric = permissionsUtil.canCreateMetric({
    // Don't pass in managedBy as we allow non-admins to duplicate official metrics - the duplicated metric will be non-official
    projects: metric.projects,
  });
  const managedExternally =
    !!metric.managedBy && ["api", "config"].includes(metric.managedBy);
  const canEditMetric =
    !managedExternally && permissionsUtil.canUpdateMetric(metric, {});
  const canDeleteMetric =
    !managedExternally && permissionsUtil.canDeleteMetric(metric);
  const datasource = metric.datasource
    ? getDatasourceById(metric.datasource)
    : null;
  const canRunMetricQuery =
    !!datasource && permissionsUtil.canRunMetricQueries(datasource);

  const analysis =
    metric.analysis && "average" in metric.analysis ? metric.analysis : null;
  const segment = getSegmentById(metric.segment || "");
  const supportsSQL = datasource?.properties?.queryLanguage === "sql";
  const { status } = getQueryStatus(metric.queries || [], metric.analysisError);
  const hasQueries = metric.queries?.length > 0;
  const binomial = metric.type === "binomial";
  const isEditing = editMode !== null;
  const editsBlocked = isEditing || renaming ? EDITS_BLOCKED_REASON : null;
  // While editing, a rename joins the edit and shows until it's saved.
  const shownName = isEditing ? (values.name ?? metric.name) : metric.name;

  const denominator = metric.denominator
    ? metrics.find((m) => m.id === metric.denominator)
    : undefined;

  const variables = {
    metricName: metric.name,
    tags: metric.tags || [],
    metricType: metric.type,
    metricDatasource: datasource?.name || "",
  };

  const update = async (changes: Partial<MetricInterface>) => {
    await apiCall(`/metric/${metric.id}`, {
      method: "PUT",
      body: JSON.stringify(changes),
    });
    mutateDefinitions({});
    await mutate();
  };

  const startEditing = (mode: "details" | "full") => {
    const seed = metricSettingsFormValues(metric, orgMetricDefaults, settings);
    form.reset(seed);
    setBaseline(seed);
    setSaveError(null);
    // Sections grow or shrink into place as editing starts and ends.
    withViewTransition(() => setEditMode(mode));
  };

  // Inputs outside a <form> skip the browser's checks, so they're made here.
  const { priorSettings: prior, windowSettings: metricWindow } = values;
  const builderMode =
    !!datasource?.properties?.hasSettings &&
    !(supportsSQL && values.queryFormat === "sql");
  const queryChanged = changed(
    "type",
    "queryFormat",
    "table",
    "column",
    "conditions",
  );
  const saveChecks: [unknown, string][] = [
    [changed("name") && !values.name?.trim(), "Enter a name"],
    [
      changed("priorSettings") &&
        prior?.override &&
        prior.proper &&
        !((prior.stddev ?? NaN) > 0),
      "Prior standard deviation must be above 0",
    ],
    [
      changed("windowSettings.type", "windowSettings.windowValue") &&
        metricWindow?.type &&
        !((metricWindow.windowValue ?? NaN) >= 1),
      "Metric window must be at least 1",
    ],
    [
      changed("windowSettings.delayValue") &&
        !Number.isFinite(metricWindow?.delayValue),
      "Enter a metric delay",
    ],
    [
      changed("regressionAdjustmentOverride", "regressionAdjustmentDays") &&
        values.regressionAdjustmentOverride &&
        !((values.regressionAdjustmentDays ?? NaN) > 0),
      "Enter a CUPED lookback greater than 0 days",
    ],
    [
      queryChanged && datasource?.type === "google_analytics" && !values.table,
      "Choose a GA metric",
    ],
    [
      queryChanged &&
        builderMode &&
        !["binomial", "count"].includes(values.type ?? "") &&
        !values.column?.trim(),
      supportsSQL ? "Enter a column" : "Enter an event value expression",
    ],
    [
      queryChanged &&
        builderMode &&
        (values.conditions ?? []).some(
          (c) => !c.column?.trim() || !c.value?.trim(),
        ),
      "Enter a column and value for each condition",
    ],
  ];
  const saveBlockedReason =
    saveChecks.find(([blocked]) => blocked)?.[1] ?? null;

  const save = async () => {
    const next = form.getValues();
    setSaveError(null);
    try {
      if (
        changed(
          "type",
          "queryFormat",
          "sql",
          "table",
          "eventName",
          "valueColumn",
          "userIdTypes",
        )
      ) {
        validateQuerySettings(
          !!datasource?.properties?.hasSettings,
          supportsSQL && next.queryFormat === "sql",
          {
            ...next,
            templateVariables: {
              eventName: next.eventName,
              valueColumn: next.valueColumn,
            },
          },
        );
      }
      if (changed("cappingSettings")) {
        validateCappingSettingsValueEntered(next.cappingSettings, false);
      }
      // Only what changed, so the rest keeps following organization defaults.
      const keys = new Set(
        changes.flatMap((c) => c.paths.map((path) => path.split(".")[0])),
      );
      if (keys.has("eventName") || keys.has("valueColumn")) {
        keys.add("templateVariables");
      }
      setSaving(true);
      await update(pick(metricFormPayload(next), [...keys]));
      stopEditing();
    } catch (e) {
      setSaveError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const getMetricUsage = (metric: MetricInterface) => {
    return async (): Promise<ReactElement | null> => {
      try {
        const res = await apiCall<{
          status: number;
          ideas?: IdeaInterface[];
          experiments?: { name: string; id: string }[];
        }>(`/metric/${metric.id}/usage`, {
          method: "GET",
        });

        const experimentLinks: (string | ReactNode)[] = [];
        const ideaLinks: (string | ReactNode)[] = [];
        let subtitleText = "This metric is not referenced anywhere else.";
        if (res.ideas?.length || res.experiments?.length) {
          subtitleText = "This metric is referenced in ";
          const refs: (string | ReactNode)[] = [];
          if (res.experiments && res.experiments.length) {
            refs.push(
              res.experiments.length === 1
                ? "1 experiment"
                : res.experiments.length + " experiments",
            );
            res.experiments.forEach((e) => {
              experimentLinks.push(
                <Link href={`/experiment/${e.id}`}>{e.name}</Link>,
              );
            });
          }
          if (res.ideas && res.ideas.length) {
            refs.push(
              res.ideas.length === 1 ? "1 idea" : res.ideas.length + " ideas",
            );
            res.ideas.forEach((i) => {
              ideaLinks.push(<Link href={`/idea/${i.id}`}>{i.text}</Link>);
            });
          }
          subtitleText += refs.join(" and ");

          return (
            <div>
              <p>{subtitleText}</p>
              {(experimentLinks.length > 0 || ideaLinks.length > 0) && (
                <>
                  <div
                    className="row mx-1 mb-2 mt-1 py-2"
                    style={{ fontSize: "0.8rem" }}
                  >
                    {experimentLinks.length > 0 && (
                      <div className="col-6 text-smaller text-left">
                        Experiments:{" "}
                        <ul className="mb-0 pl-3">
                          {experimentLinks.map((l, i) => {
                            return (
                              <Fragment key={i}>
                                <li>{l}</li>
                              </Fragment>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                    {ideaLinks.length > 0 && (
                      <div className="col-6 text-smaller text-left">
                        Ideas:{" "}
                        <ul className="mb-0 pl-3">
                          {ideaLinks.map((l, i) => {
                            return (
                              <Fragment key={i}>
                                <li>{l}</li>
                              </Fragment>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </div>
                  <p className="mb-0">
                    Deleting this metric will remove these references.
                  </p>
                </>
              )}
              <p>This delete action cannot be undone. </p>
              <p>
                If you would rather keep existing references, but prevent this
                metric from being used in the future, you can archive this
                metric instead.
              </p>
            </div>
          );
        }
      } catch (e) {
        console.error(e);
        return (
          <Callout status="error">
            An error occurred getting the metric usage
          </Callout>
        );
      }
      return null;
    };
  };

  const closeMenuAnd = (action: () => void) => () => {
    setDropdownOpen(false);
    action();
  };

  const menu = (
    <DetailsPageMenu
      open={dropdownOpen}
      onOpenChange={setDropdownOpen}
      disabledReason={editsBlocked}
    >
      <DropdownMenuGroup>
        {canDuplicateMetric && (
          <DropdownMenuItem
            onClick={closeMenuAnd(() => setDuplicateModalOpen(true))}
          >
            Duplicate
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={closeMenuAnd(() => setAuditModal(true))}>
          Audit history
        </DropdownMenuItem>
      </DropdownMenuGroup>
      {canEditMetric || canDeleteMetric ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {canEditMetric && (
              <DropdownMenuItem
                onClick={async () => {
                  setDropdownOpen(false);
                  await update({
                    status:
                      metric.status === "archived" ? "active" : "archived",
                  });
                }}
              >
                {metric.status === "archived" ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
            )}
            {canDeleteMetric && (
              <DropdownMenuItem
                color="red"
                confirmation={{
                  confirmationTitle: `Delete Metric '${metric.name}'`,
                  cta: "Delete",
                  getConfirmationContent: getMetricUsage(metric),
                  submit: async () => {
                    await apiCall(`/metric/${metric.id}`, {
                      method: "DELETE",
                    });
                    mutateDefinitions({});
                    router.push("/metrics");
                  },
                  closeDropdown: () => setDropdownOpen(false),
                }}
              >
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </>
      ) : null}
    </DetailsPageMenu>
  );

  // Into full editing, keeping a description edit already open, then to the type.
  const editType = canEditMetric
    ? () => {
        if (editMode === null) startEditing("full");
        else if (editMode === "details")
          withViewTransition(() => setEditMode("full"));
        goToField("metric-type");
      }
    : null;

  const pencil = (label: string, edit: RailEdit) =>
    canEditMetric ? (
      <PanelEditButton label={label} onClick={() => setRailEdit(edit)} />
    ) : null;

  const runAnalysis = canRunMetricQuery ? (
    <RunQueriesButton
      icon="refresh"
      cta={analysis ? "Refresh" : "Run analysis"}
      radixVariant={analysis ? "ghost" : "solid"}
      mutate={mutate}
      model={metric}
      cancelEndpoint={`/metric/${metric.id}/analysis/cancel`}
      disabled={previewStale}
      onSubmit={async () => {
        try {
          await apiCall(`/metric/${metric.id}/analysis`, {
            method: "POST",
          });
          mutate();
        } catch (e) {
          console.error(e);
        }
      }}
    />
  ) : null;

  const preview = datasource ? (
    <Flex direction="column" gap="3">
      {segments.length > 0 && (
        <Flex align="center" gap="2">
          <Text color="text-mid">
            Segment: {segment?.name || <Muted>Everyone</Muted>}
          </Text>
          {canEditMetric && canRunMetricQuery
            ? pencil("Change segment", "segment")
            : null}
        </Flex>
      )}
      {denominator && (
        <Text size="sm" color="text-low">
          Only the numerator is aggregated here. The denominator (
          {denominator.name}) is only used in experiment analyses.
        </Text>
      )}
      {hasQueries && status === "failed" && (
        <Callout status="error" size="sm">
          Error running the analysis.{" "}
          <ViewAsyncQueriesButton
            queries={metric.queries.map((q) => q.query)}
            error={metric.analysisError}
            ctaComponent={(onClick) => (
              <Link onClick={onClick}>View queries</Link>
            )}
          />
        </Callout>
      )}
      {hasQueries && status === "running" && (
        <Callout status="info" size="sm">
          Your analysis is running.{" "}
          {analysis && "The data below is from the previous run."}
        </Callout>
      )}
      {previewStale && (
        <Callout status="info" size="sm">
          The preview runs the saved metric. Save your changes to preview them.
        </Callout>
      )}
      {analysis &&
        status === "succeeded" &&
        (metric.segment || analysis.segment) &&
        metric.segment !== analysis.segment && (
          <Callout status="info" size="sm">
            The graphs below use an old Segment. Refresh them to see the latest
            numbers.
          </Callout>
        )}
      {!analysis ? (
        <PreviewEmptyState
          description={
            canRunMetricQuery
              ? "Run an analysis to preview this metric"
              : "No data for this metric yet"
          }
        />
      ) : !analysis.dates?.length ? (
        <PreviewEmptyState
          title="No data"
          description="Nothing matched this metric"
          placeholder={false}
        />
      ) : (
        <>
          {!binomial && (
            <Box>
              <Text as="div" color="text-mid">
                Average
              </Text>
              <PreviewHeadline
                value={getMetricFormatter(metric.type)(analysis.average, {
                  currency: displayCurrency,
                })}
              />
            </Box>
          )}
          <Box>
            {!binomial && (
              <>
                <GraphHeader
                  title="Daily average"
                  id="toggle-group-by-avg"
                  tip="The average metric value on a day, divided by the number of unique units (e.g. users) that day. Smoothing averages values and standard deviations over the 7 trailing days."
                  smoothed={smoothByAvg === "week"}
                  setSmoothed={(on) => setSmoothByAvg(on ? "week" : "day")}
                />
                <DateGraph
                  type={metric.type}
                  method="avg"
                  dates={analysis.dates}
                  smoothBy={smoothByAvg}
                  onHover={({ d }) => setHoverDate(d)}
                  hoverDate={hoverDate}
                  height={GRAPH_HEIGHT}
                />
              </>
            )}
            <GraphHeader
              title={binomial ? "Daily count" : "Daily sum"}
              id="toggle-group-by-sum"
              tip={
                binomial
                  ? "The count of units (e.g. users) in the metric source each day. Smoothing averages counts over the 7 trailing days."
                  : "The sum of values in the metric source each day. Smoothing averages values over the 7 trailing days."
              }
              smoothed={smoothBySum === "week"}
              setSmoothed={(on) => setSmoothBySum(on ? "week" : "day")}
            />
            <DateGraph
              type={metric.type}
              method="sum"
              dates={analysis.dates}
              smoothBy={smoothBySum}
              onHover={({ d }) => setHoverDate(d)}
              hoverDate={hoverDate}
              height={GRAPH_HEIGHT}
            />
          </Box>
        </>
      )}
      <PreviewFooter>
        <Flex justify="between" align="center" gap="3">
          <Flex direction="column" minWidth="0">
            {analysis ? (
              <Tooltip content={datetime(analysis.createdAt)}>
                <span tabIndex={0}>
                  <Text size="sm" color="text-mid">
                    Updated {abbreviateAgo(analysis.createdAt)}
                  </Text>
                </span>
              </Tooltip>
            ) : null}
            {hasQueries && status !== "failed" && (
              <ViewAsyncQueriesButton
                queries={metric.queries.map((q) => q.query)}
                error={metric.analysisError}
                ctaComponent={(onClick) => (
                  <Link size="sm" onClick={onClick}>
                    View queries
                  </Link>
                )}
              />
            )}
          </Flex>
          {runAnalysis}
        </Flex>
      </PreviewFooter>
    </Flex>
  ) : null;

  const rail = (
    <DetailsPanel
      tab={details.panelTab}
      setTab={details.setPanelTab}
      discussion={{
        type: "metric",
        id: metric.id,
        projects: metric.projects || [],
        allowNewComments: true,
      }}
    >
      {preview ? (
        <>
          {preview}
          {/* Across the rail, as between the fact metric page's preview and details. */}
          <Box mx="-5">
            <Separator size="4" />
          </Box>
        </>
      ) : null}
      <PanelSection title="Details">
        <TagsField
          tags={metric.tags}
          type="metrics"
          action={pencil("Edit tags", "tags")}
        />
        <ProjectsField
          projects={metric.projects ?? []}
          action={pencil("Edit projects", "projects")}
        />
        <OwnerField
          owner={metric.owner || ""}
          action={pencil("Edit owner", "owner")}
        />
        <Metadata
          size="sm"
          stacked
          label="Metric Type"
          value={
            <PanelText>
              {capitalize((isEditing && values.type) || metric.type)}
            </PanelText>
          }
          action={
            editType ? (
              <PanelEditButton
                label="Edit metric type"
                onClick={editType}
                blockedReason={renaming ? editsBlocked : null}
              />
            ) : null
          }
        />
        <Metadata
          size="sm"
          stacked
          label="Data Source"
          value={
            <PanelText>
              {datasource ? (
                <Link href={`/datasources/${datasource.id}`}>
                  {datasource.name}
                </Link>
              ) : (
                "None"
              )}
            </PanelText>
          }
        />
      </PanelSection>
    </DetailsPanel>
  );

  const ribbon = (
    <StagedEditsBar
      changes={
        changes.length ? (
          <StagedChangesPopover
            open={changesOpen}
            onOpenChange={setChangesOpen}
            count={changes.length}
          >
            {changes.map((change) => (
              <StagedChange
                key={change.label}
                label={change.label}
                review={
                  baseline
                    ? {
                        before: pickPaths(baseline, change.paths),
                        after: pickPaths(values, change.paths),
                      }
                    : null
                }
                discard={() => {
                  if (!baseline) return;
                  form.reset(
                    restorePaths(form.getValues(), baseline, change.paths),
                  );
                }}
                keepMine={null}
                incompatible={null}
                saving={saving}
              />
            ))}
          </StagedChangesPopover>
        ) : (
          <Text color="text-mid">No unsaved changes</Text>
        )
      }
      saving={saving}
      saveDisabled={!!saveBlockedReason}
      notes={
        (saveBlockedReason ?? saveError) ? (
          <HelperText status="error" size="sm">
            {saveBlockedReason ?? saveError}
          </HelperText>
        ) : null
      }
      onDiscard={() => navigationGuard.confirmThen(stopEditing)}
      onSave={save}
    />
  );

  return (
    <>
      {isEditing && footerEl && createPortal(ribbon, footerEl)}
      {navigationGuard.pendingHref || navigationGuard.confirmingSwitch ? (
        <ConfirmDialog
          title={
            navigationGuard.pendingHref
              ? "Leave without saving?"
              : "Discard unsaved changes?"
          }
          content={
            navigationGuard.pendingHref
              ? "You have unsaved changes to this metric. Leaving this page discards them."
              : "Your changes to this metric will be lost."
          }
          // Staying is the primary action; leaving is the secondary one.
          yesText="Keep editing"
          noText={
            navigationGuard.pendingHref ? "Leave page" : "Discard changes"
          }
          onConfirm={navigationGuard.cancelNavigation}
          onCancel={navigationGuard.confirmNavigation}
          onDismiss={navigationGuard.cancelNavigation}
        />
      ) : null}
      {duplicateModalOpen && (
        <MetricModal
          mode="duplicate"
          currentMetric={{
            ...metric,
            name: metric.name + " (copy)",
            // If managedBy is admin, only copy that over if the user has the ManageOfficialResources policy
            managedBy: "",
          }}
          close={() => setDuplicateModalOpen(false)}
          source="metrics-detail"
        />
      )}
      {auditModal && (
        <ModalStandard
          trackingEventModalType=""
          open={true}
          header="Audit Log"
          close={() => setAuditModal(false)}
          size="lg"
          closeCta="Close"
        >
          <HistoryTable type="metric" id={metric.id} />
        </ModalStandard>
      )}
      {railEdit === "tags" && (
        <EditTagsForm
          cancel={() => setRailEdit(null)}
          mutate={mutate}
          tags={metric.tags || []}
          save={(tags) => update({ tags })}
          source="mid"
        />
      )}
      {railEdit === "projects" && (
        <EditProjectsForm
          label={<>Projects</>}
          cancel={() => setRailEdit(null)}
          entityName="Metric"
          mutate={mutate}
          value={metric.projects || []}
          permissionRequired={(project) =>
            permissionsUtil.canUpdateMetric({ projects: [project] }, {})
          }
          save={(projects) => update({ projects })}
        />
      )}
      {railEdit === "owner" && (
        <EditOwnerModal
          cancel={() => setRailEdit(null)}
          owner={metric.owner}
          save={(owner) => update({ owner })}
          mutate={mutate}
        />
      )}
      {railEdit === "segment" && (
        <PickSegmentModal
          close={() => setRailEdit(null)}
          datasource={metric.datasource || ""}
          save={async (s) => {
            await update({ segment: s || "" });
            // Run the analysis with the new segment
            await apiCall(`/metric/${metric.id}/analysis`, {
              method: "POST",
            });
            mutate();
          }}
          segment={metric.segment || ""}
        />
      )}

      <PageHead
        breadcrumb={[
          { display: "Metrics", href: "/metrics" },
          { display: metric.name },
        ]}
      />

      <DetailsPageTitleBar
        title={
          <>
            {shownName}
            <OfficialBadge
              type="metric"
              managedBy={metric.managedBy || ""}
              iconSize="0.7em"
              ml="1"
              mr="0"
            />
          </>
        }
        name={shownName}
        renameTarget={metric.id}
        onRename={
          !canEditMetric
            ? null
            : isEditing
              ? async (name) => form.setValue("name", name)
              : (name) => update({ name })
        }
        stagesRename={isEditing}
        nameChanged={changed("name")}
        onRenamingChange={setRenaming}
        badges={
          metric.status === "archived" ? (
            <Badge label="Archived" color="gray" />
          ) : null
        }
        actions={
          <DetailsPageActions
            newDraft={
              canEditMetric && !isEditing ? (
                <Tooltip content={editsBlocked} enabled={renaming}>
                  <Button
                    disabled={renaming}
                    onClick={() => startEditing("full")}
                  >
                    Edit metric
                  </Button>
                </Tooltip>
              ) : null
            }
            menu={menu}
          />
        }
      >
        {metric.status === "archived" && (
          <Callout status="info" mt="3">
            <strong>This metric is archived.</strong> Existing references will
            continue working, but you will be unable to add this metric to new
            experiments.
          </Callout>
        )}
        <ReplacedByCallout metricId={metric.id} />
      </DetailsPageTitleBar>

      <DetailsPageTabs
        value={activeTab}
        onValueChange={setTab}
        triggers={
          <>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="experiments">Experiments</TabsTrigger>
          </>
        }
        detailsOpen={details.open}
        setDetailsOpen={activeTab === "overview" ? details.toggle : null}
        statusBar={
          <div ref={setRibbonEl}>
            <RevisionStatusBarView
              flush
              draft={false}
              icon={<PiInfo />}
              label="Legacy metric"
              message="Fact Metrics are recommended for new metrics"
              actions={
                <Link external href={`${docsOrigin}${docSections.factTables}`}>
                  Learn about Fact Metrics
                </Link>
              }
            />
          </div>
        }
      />

      <DetailsPanelLayout
        details={details}
        stickyTop={tabsBottom + ribbonHeight}
        panel={activeTab === "overview" ? rail : null}
        footer={<div ref={setFooterEl} />}
      >
        <Box className="details-column" pt="2">
          {activeTab === "overview" ? (
            <>
              <CustomMarkdown page="metric" variables={variables} />
              <PageSection name="details" first>
                <SetupFieldRow
                  label="Description"
                  labelSize="lg"
                  changed={changed("description")}
                  content={isEditing ? "control" : "text"}
                  // One line with its pencil, so the label centres on it.
                  labelAlign={
                    !isEditing && !metric.description ? "center" : "top"
                  }
                >
                  {isEditing ? (
                    <AIRichTextField
                      value={values.description || ""}
                      onChange={(v) => form.setValue("description", v)}
                      autoFocus={editMode === "details"}
                      height="xs"
                      collapsibleToolbar
                      aiSuggestFunction={suggestDescription}
                      aiButtonText="Suggest description"
                      trackingSource="metric-page"
                    />
                  ) : canEditMetric ? (
                    <Flex
                      align={metric.description ? "start" : "center"}
                      gap="2"
                      className={revealsQuickEdit}
                    >
                      <Box minWidth="0">
                        <ExperimentTextValue
                          field="description"
                          value={metric.description || ""}
                        />
                      </Box>
                      <QuickEditButton
                        label="Edit description"
                        onClick={() => startEditing("details")}
                        blockedReason={editsBlocked}
                      />
                    </Flex>
                  ) : (
                    <ExperimentTextValue
                      field="description"
                      value={metric.description || ""}
                    />
                  )}
                </SetupFieldRow>
              </PageSection>
              <UnsavedChangesProvider value={changed}>
                <LegacyMetricSections
                  metric={metric}
                  form={form}
                  editing={editMode === "full"}
                  onEditType={renaming ? null : editType}
                />
              </UnsavedChangesProvider>
            </>
          ) : (
            <MetricExperiments metric={metric} outerClassName="" />
          )}
        </Box>
      </DetailsPanelLayout>
    </>
  );
}
