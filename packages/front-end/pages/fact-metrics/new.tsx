import { useRouter } from "next/router";
import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { FactMetricInterface } from "shared/types/fact-table";
import { isProjectListValidForProject } from "shared/util";
import { getFactMetricPrimaryFactTableId } from "shared/experiments";
import { CommercialFeature } from "shared/enterprise";
import { getFactMetricCommercialFeature } from "@/services/factMetrics";
import { duplicateFactMetric } from "@/services/metrics";
import { getSafeReturnUrl } from "@/services/returnUrl";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import {
  DetailsPageTabs,
  DetailsPageTitleBar,
} from "@/components/Layout/DetailsPageHeader";
import { TabsTrigger } from "@/ui/Tabs";
import Badge from "@/ui/Badge";
import PageHead from "@/components/Layout/PageHead";
import LoadingOverlay from "@/components/LoadingOverlay";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useUser } from "@/services/UserContext";
import UpgradeMessage from "@/components/Marketing/UpgradeMessage";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import MetricWorkspace from "@/components/FactTables/MetricEditor/MetricWorkspace";
import { DetailsPanelLayout, useDetailsPanel } from "@/components/DetailsPanel";
import {
  PREVIEW_RAIL_WIDTH,
  PREVIEW_RAIL_MIN_CONTENT_WIDTH_PX,
  PREVIEW_RAIL_NARROW_BREAKPOINT_PX,
} from "@/components/FactTables/MetricEditor/PreviewPanel";
import {
  parseMetricTemplate,
  parseRowFiltersParam,
  TemplateMetric,
} from "@/components/FactTables/MetricEditor/templateMetric";

export default function NewFactMetricPage() {
  const router = useRouter();
  const [ribbonEl, setRibbonEl] = useState<HTMLDivElement | null>(null);
  const [previewEl, setPreviewEl] = useState<HTMLDivElement | null>(null);
  const preview = useDetailsPanel({
    openKey: "factMetricPreviewOpen",
    widthKey: "factMetricPreviewWidth",
    defaultWidth: PREVIEW_RAIL_WIDTH,
    narrowBreakpointPx: PREVIEW_RAIL_NARROW_BREAKPOINT_PX,
    tab: "overview",
    homeTab: "overview",
  });
  const {
    project,
    ready,
    mutateDefinitions,
    getFactMetricById,
    getFactTableById,
    factMetrics,
    factTables,
    datasources,
  } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { hasCommercialFeature } = useUser();

  const [upgradeModal, setUpgradeModal] = useState<null | {
    source: string;
    commercialFeature: CommercialFeature;
  }>(null);

  const returnUrl = getSafeReturnUrl(router.query.returnUrl);
  const backLabel =
    returnUrl === "/metrics" ? "Back to all metrics" : "Go back";

  if (!ready || !router.isReady) return <LoadingOverlay />;

  const fromQuery = <T,>(
    key: string,
    lookup: (id: string) => T | null,
  ): T | null => {
    const v = router.query[key];
    return typeof v === "string" ? lookup(v) : null;
  };

  const initialFactTable = fromQuery("factTable", getFactTableById);
  if (router.query.factTable && !initialFactTable) {
    return (
      <Callout status="error">
        Could not find the requested fact table.{" "}
        <Link href={returnUrl}>{backLabel}</Link>
      </Callout>
    );
  }

  // ?rowFilters=<json> seeds the fact table's row filters (useFactMetricFlow
  // sets it, e.g. "Add Fact Metric for this event").
  const initialRowFilters = initialFactTable
    ? (parseRowFiltersParam(router.query.rowFilters) ?? undefined)
    : undefined;

  // ?addMetric=<json> (crafted externally - docs, support, onboarding,
  // nothing in this repo generates the link) pre-fills a metric from a
  // template; MetricWorkspace completes the mapping itself (its numerator
  // has no factTableId yet). A template is the more deliberate of the two
  // seed sources, so it wins if a URL somehow carries both.
  const rawTemplate =
    typeof router.query.addMetric === "string" ? router.query.addMetric : null;
  let template: TemplateMetric | null = null;
  let templateError: string | null = null;
  if (rawTemplate) {
    try {
      template = parseMetricTemplate(rawTemplate);
    } catch (e) {
      templateError = e.message;
    }
  }

  const duplicateSource = template
    ? null
    : fromQuery("duplicate", getFactMetricById);
  if (router.query.duplicate && !router.query.addMetric && !duplicateSource) {
    return (
      <Callout status="error">
        Could not find the metric to duplicate.{" "}
        <Link href={returnUrl}>{backLabel}</Link>
      </Callout>
    );
  }

  const duplicateFrom =
    template ??
    (duplicateSource
      ? duplicateFactMetric(
          duplicateSource,
          permissionsUtil.canCreateOfficialResources(duplicateSource),
        )
      : null);

  // Check the Projects the new metric will actually get (MetricWorkspace
  // copies them from its fact table), not just the Project picked in the
  // header. The Add and Duplicate buttons that link here check the same.
  const seedFactTable =
    (duplicateSource &&
      getFactTableById(getFactMetricPrimaryFactTableId(duplicateSource))) ||
    initialFactTable;
  const canCreate = permissionsUtil.canCreateFactMetric({
    projects: seedFactTable
      ? seedFactTable.projects || []
      : project
        ? [project]
        : [],
    managedBy: "",
  });

  // Seeded templates and duplicates can bypass the metric type picker.
  const seedMetricType = template?.metricType ?? duplicateSource?.metricType;
  const commercialFeature = getFactMetricCommercialFeature(seedMetricType);
  const missingCommercialFeature =
    commercialFeature && !hasCommercialFeature(commercialFeature)
      ? commercialFeature
      : null;

  const hasDatasource = datasources.some(
    (d) =>
      isProjectListValidForProject(d.projects, project) &&
      d.properties?.queryLanguage === "sql",
  );
  const hasFactTable = factTables.some((t) =>
    isProjectListValidForProject(t.projects, project),
  );

  const nameCollision =
    !!template && factMetrics.some((f) => f.name === template.name);

  return (
    <>
      {upgradeModal && (
        <UpgradeModal
          close={() => setUpgradeModal(null)}
          source={upgradeModal.source}
          commercialFeature={upgradeModal.commercialFeature}
        />
      )}
      <PageHead
        breadcrumb={[
          { display: "Metrics", href: "/metrics" },
          { display: "New Fact Metric" },
        ]}
      />
      <DetailsPageTitleBar
        title="New Fact Metric"
        badges={
          <Badge label="Draft" color="pink" variant="solid" radius="full" />
        }
      />
      {/* Its other tabs show what a saved metric is used in. */}
      <DetailsPageTabs
        value="overview"
        onValueChange={() => {}}
        triggers={<TabsTrigger value="overview">Overview</TabsTrigger>}
        detailsOpen={preview.open}
        setDetailsOpen={preview.toggle}
        panelName="preview"
      />
      <DetailsPanelLayout
        details={preview}
        minContentWidth={PREVIEW_RAIL_MIN_CONTENT_WIDTH_PX}
        footer={<div ref={setRibbonEl} />}
        panel={
          <Flex
            ref={setPreviewEl}
            direction="column"
            flexGrow="1"
            minHeight="0"
          />
        }
      >
        <Box className="details-column" pt="2">
          {!canCreate ? (
            <Callout status="error">
              You don&apos;t have permission to create Fact Metrics in this
              Project. <Link href={returnUrl}>{backLabel}</Link>
            </Callout>
          ) : !hasDatasource ? (
            <Callout status="info">
              Connect a Data Source to create a metric.{" "}
              <Link href="/datasources">Connect Data Source</Link>
            </Callout>
          ) : !hasFactTable ? (
            <Callout status="info">
              Create a fact table to define your metric.{" "}
              <Link href="/fact-tables">Go to fact tables</Link>
            </Callout>
          ) : templateError ? (
            <Callout status="error" mb="3">
              Failed to parse metric template: {templateError}{" "}
              <Link href={returnUrl}>{backLabel}</Link>
            </Callout>
          ) : missingCommercialFeature ? (
            <UpgradeMessage
              commercialFeature={missingCommercialFeature}
              upgradeMessage={`create ${
                // Match the type picker's "Percentile" label.
                seedMetricType === "quantile" ? "percentile" : seedMetricType
              } metrics`}
              showUpgradeModal={() =>
                setUpgradeModal({
                  source: `${template ? "metric-template" : "metric-duplicate"}-${missingCommercialFeature}`,
                  commercialFeature: missingCommercialFeature,
                })
              }
            />
          ) : (
            <>
              {nameCollision && template && (
                <Callout status="warning" mb="3">
                  A metric with the name &quot;{template.name}&quot; already
                  exists.
                </Callout>
              )}
              <MetricWorkspace
                ribbonEl={ribbonEl}
                previewEl={previewEl}
                existing={null}
                duplicateFrom={duplicateFrom}
                initialFactTable={initialFactTable}
                initialRowFilters={initialRowFilters}
                initialDatasource={
                  typeof router.query.datasource === "string"
                    ? router.query.datasource
                    : undefined
                }
                isEditing={true}
                mutate={mutateDefinitions}
                onSaved={(metric: FactMetricInterface) =>
                  router.replace(`/fact-metrics/${metric.id}`)
                }
                onCancel={() => router.push(returnUrl)}
                source={
                  typeof router.query.source === "string"
                    ? router.query.source
                    : template
                      ? "querystring"
                      : "direct"
                }
              />
            </>
          )}
        </Box>
      </DetailsPanelLayout>
    </>
  );
}
