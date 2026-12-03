import { UseFormReturn } from "react-hook-form";
import { ReactNode, useEffect, useRef, useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import clsx from "clsx";
import { PiPlus } from "react-icons/pi";
import { ColumnRef, FactMetricInterface } from "shared/types/fact-table";
import { reconcileInlineFilterPrompts } from "shared/experiments";
import {
  CreateFactMetricFormProps,
  getInitialInlineFilters,
} from "@/services/metrics";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAgentPanelBesidePage } from "@/components/Agent/AgentPanelContext";
import { useUser } from "@/services/UserContext";
import useFullFactTable from "@/hooks/useFullFactTable";
import SectionFrame from "@/components/SectionFrame";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import TextField from "@/ui/TextField";
import { Select, SelectItem } from "@/ui/Select";
import Callout from "@/ui/Callout";
import { MetricWindowSettingsForm } from "@/components/Metrics/MetricForm/MetricWindowSettingsForm";
import DataList from "@/ui/DataList";
import TagsInput from "@/components/Tags/TagsInput";
import { RowFilterInput } from "@/components/FactTables/RowFilterInput";
import FunnelStepsInput from "@/components/FactTables/FunnelStepsInput";
import CompoundComponentsInput from "@/components/FactTables/CompoundComponentsInput";
import MetricTypeSelect, {
  MetricTypeIcon,
  TYPE_LABELS,
} from "@/components/FactTables/MetricEditor/MetricTypeSelect";
import AdvancedSettings, {
  ADVANCED_CARD_ID,
  ADVANCED_FIRST_FIELD_ID,
} from "@/components/FactTables/MetricEditor/AdvancedSettings";
import MetricSlices, {
  AUTO_SLICES_CARD_ID,
  AUTO_SLICES_ID,
} from "@/components/FactTables/MetricEditor/MetricSlices";
import FactTableLink from "@/components/FactTables/MetricEditor/FactTableLink";
import FilterSummary from "@/components/FactTables/MetricEditor/FilterSummary";
import FunnelStepsDisplay from "@/components/FactTables/MetricEditor/FunnelStepsDisplay";
import CompoundComponentsDisplay from "@/components/FactTables/MetricEditor/CompoundComponentsDisplay";
import DataSourcePicker from "@/components/DataSourcePicker";
import PreviewPanel from "@/components/FactTables/MetricEditor/PreviewPanel";
import { useSuggestMetricDescription } from "@/components/FactTables/MetricEditor/useSuggestMetricDescription";
import AIRichTextField from "@/components/Markdown/AIRichTextField";
import Markdown from "@/components/Markdown/Markdown";
import MultiSelectField from "@/ui/MultiSelectField";
import SelectOwner from "@/components/Owner/SelectOwner";
import Owner from "@/components/Avatar/Owner";
import SortedTags from "@/components/Tags/SortedTags";
import { tagLinkProps } from "@/services/search";
import useProjectOptions from "@/hooks/useProjectOptions";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import {
  CardEditButton,
  QuickEditRow,
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import {
  getFunnelPreviewSQL,
  getPreviewSQL,
} from "@/components/FactTables/MetricEditor/previewSql";
import ColumnSelect from "@/components/FactTables/MetricEditor/ColumnSelect";
import ThresholdBasisRow, {
  ThresholdBasisValue,
} from "@/components/FactTables/MetricEditor/typeFields/ThresholdBasisRow";
import RetentionFields from "@/components/FactTables/MetricEditor/typeFields/RetentionFields";
import QuantileFields from "@/components/FactTables/MetricEditor/typeFields/QuantileFields";
import RatioFields from "@/components/FactTables/MetricEditor/typeFields/RatioFields";
import {
  applyFormType,
  formTypeFromStored,
  FormMetricType,
  onFactTableChange,
  onShapeChange,
  shapeForValueType,
  UnrepresentableReason,
  windowOk,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";
import styles from "./MetricEditor.module.scss";

const UNREPRESENTABLE_REASON_COPY: Record<UnrepresentableReason, string> = {
  "retention-lookback-window":
    "its lookback window is relative to the experiment end, which is not supported here",
  "sketch-aggregation":
    "it uses an HLL or KLL sketch aggregation, which isn't supported here",
  "quantile-event-count-column":
    "it uses a quantile event-count column, which isn't supported here",
  "mean-on-distinct-users":
    "it averages a distinct-users column, which isn't supported here",
  "unsupported-aggregate-filter":
    "its threshold comparison uses a column or basis that isn't supported here",
};

type DetailField = "name" | "description" | "tags" | "projects" | "owner";
const DETAIL_FIELD_IDS: Record<DetailField, string> = {
  name: "metric-name",
  description: "metric-description",
  tags: "metric-tags",
  projects: "metric-projects",
  owner: "metric-owner",
};

// An add action as the experiment page draws them: a plus, then its name.
function AddLink({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Link onClick={onClick}>
      {/* Inline, so the link's hover underline reaches the text. */}
      <PiPlus style={{ verticalAlign: "-0.125em", marginRight: 4 }} />
      {children}
    </Link>
  );
}

export default function MetricEditor({
  form,
  canEdit,
  onRepresentableChange,
  existingMetric,
  detailRows = null,
  onStartEdit = null,
}: {
  existingMetric?: FactMetricInterface | null;
  // More rows for the Details card, after the form's own.
  detailRows?: ReactNode;
  // Opens page edit mode from a view-mode link; null without edit access.
  onStartEdit?: (() => void) | null;
  form: UseFormReturn<CreateFactMetricFormProps>;
  canEdit: boolean;
  // Lets MetricWorkspace gate its Save button on the same representable
  // check this component already computes for its own unrepresentable-
  // definition Callout, instead of deriving formTypeFromStored a second time
  // from the same form fields.
  onRepresentableChange?: (representable: boolean) => void;
}) {
  const {
    getFactTableById,
    getDatasourceById,
    factTables,
    datasources,
    project,
    projects,
    getProjectById,
  } = useDefinitions();
  const { hasCommercialFeature } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const projectOptions = useProjectOptions(
    (p) => permissionsUtil.canUpdateFactMetric({ projects: [p] }, {}),
    existingMetric?.projects ?? [],
  );
  const suggestDescription = useSuggestMetricDescription(
    existingMetric?.id ?? null,
  );
  const panelBesidePage = useAgentPanelBesidePage();
  const [showDescription, setShowDescription] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const description = form.watch("description");
  const tags = form.watch("tags") ?? [];
  // A view-mode row, link or card opens edit mode with a field focused, and
  // what was clicked kept where it was on screen. A field's row is `${id}-row`.
  const jump = useRef<{
    focusId: string;
    anchorId: string;
    top: number | null;
  } | null>(null);
  const startEditAt = (focusId: string, anchorId = `${focusId}-row`) => {
    const anchor = document.getElementById(anchorId);
    jump.current = {
      focusId,
      anchorId,
      top: anchor ? anchor.getBoundingClientRect().top : null,
    };
    onStartEdit?.();
  };
  const quickEdit = onStartEdit
    ? (field: DetailField) => () => {
        if (field === "description") setShowDescription(true);
        if (field === "tags") setShowTags(true);
        startEditAt(DETAIL_FIELD_IDS[field]);
      }
    : null;
  useEffect(() => {
    const target = jump.current;
    if (!canEdit || !target) return;
    jump.current = null;
    // The field itself, or the first control in it. The description's editor
    // takes focus itself as it mounts.
    const el = document.getElementById(target.focusId);
    const control = el?.matches("input, textarea, button")
      ? el
      : el?.querySelector<HTMLElement>("input, textarea, button");
    control?.focus({ preventScroll: true });
    const anchor = document.getElementById(target.anchorId);
    const top = target.top;
    const pin = () => {
      if (anchor && top !== null) {
        window.scrollBy({
          top: anchor.getBoundingClientRect().top - top,
          // Held in place, not carried there by the page's smooth scrolling.
          behavior: "instant",
        });
      }
    };
    pin();
    // One left off screen, or under the pinned tabs or save bar, comes to the
    // middle, as when a collapsed card at the page's foot opens.
    const box = control?.getBoundingClientRect();
    if (
      box &&
      (box.top < window.innerHeight * 0.15 ||
        box.bottom > window.innerHeight * 0.85)
    ) {
      control?.scrollIntoView({ block: "center" });
      return;
    }
    // Content that loads late above it, such as the description's editor,
    // would push it down; it stays put until that settles or the user scrolls.
    const observer = new ResizeObserver(pin);
    observer.observe(document.body);
    const stop = () => observer.disconnect();
    const timer = setTimeout(stop, 1000);
    window.addEventListener("wheel", stop, { once: true });
    window.addEventListener("touchmove", stop, { once: true });
    return () => {
      clearTimeout(timer);
      stop();
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
    };
  }, [canEdit]);
  const [showCappingConversionNotice, setShowCappingConversionNotice] =
    useState(false);
  // Funnel steps and compound components only have row filters, so a
  // threshold's aggregate comparison can't come along. It stays in the form's
  // stale numerator and returns if the user switches back to threshold.
  const [showThresholdDroppedNotice, setShowThresholdDroppedNotice] =
    useState(false);
  const cappingSettings = form.watch("cappingSettings");

  const metricType = form.watch("metricType");
  const numerator = form.watch("numerator");
  const denominator = form.watch("denominator");
  const denominatorTableOverridden = useRef(
    !!denominator?.factTableId &&
      denominator.factTableId !== numerator.factTableId,
  );
  // Tables that already got their inline-filter prompts:
  // - existing metric: its saved tables, so editing adds no empty prompts
  // - new metric, duplicate, mapped template: none, so prompts are added
  const initializedFilterTables = useRef(
    existingMetric
      ? {
          numerator: numerator.factTableId,
          denominator: denominator?.factTableId ?? "",
        }
      : { numerator: "", denominator: "" },
  );
  useEffect(() => {
    if (!canEdit || metricType === "funnel" || metricType === "compound") {
      return;
    }
    for (const field of ["numerator", "denominator"] as const) {
      const ref = field === "numerator" ? numerator : denominator;
      if (field === "denominator" && metricType !== "ratio") continue;
      const table = getFactTableById(ref?.factTableId ?? "");
      if (!ref || !table || initializedFilterTables.current[field] === table.id)
        continue;
      initializedFilterTables.current[field] = table.id;
      const rowFilters = getInitialInlineFilters(table, ref.rowFilters);
      if (rowFilters.length !== (ref.rowFilters?.length ?? 0)) {
        form.setValue(field, { ...ref, rowFilters });
      }
    }
  }, [canEdit, metricType, numerator, denominator, getFactTableById, form]);
  const quantileSettings = form.watch("quantileSettings");
  const windowSettings = form.watch("windowSettings");
  const funnelSettings = form.watch("funnelSettings");
  const compoundSettings = form.watch("compoundSettings");
  const datasourceId = form.watch("datasource");
  const datasource = getDatasourceById(datasourceId);
  const hasCountDistinctHLL = !!datasource?.properties?.hasCountDistinctHLL;
  const quantileAvailableForDatasource =
    !!datasource?.properties?.hasQuantileTesting;

  const primaryFactTableId =
    metricType === "funnel"
      ? (funnelSettings?.steps[0]?.factTableId ?? "")
      : metricType === "compound"
        ? (compoundSettings?.components[0]?.factTableId ?? "")
        : numerator.factTableId;
  // useDefinitions()'s own factTables/getFactTableById return the slimmed
  // definitions-endpoint shape (no jsonFields per column) - fine for the
  // Fact Table select's own options list, but every column/filter picker
  // rendered below needs the full fact table, or JSON sub-field columns are
  // simply missing and an existing filter referencing one reads as invalid.
  const { factTable } = useFullFactTable(primaryFactTableId || null);
  // A new metric picks its datasource up front (page-level picker); every
  // fact table select below only offers that datasource's tables. Existing
  // metrics can't change datasource (the update payload omits it).
  const isNew = canEdit && !existingMetric;
  const datasourceOptions = datasources.filter((d) =>
    factTables.some((ft) => ft.datasource === d.id),
  );
  // The guessed default (org default / first datasource) may have no fact
  // tables, which would leave every select empty - fall back to one that does.
  useEffect(() => {
    if (!isNew || !datasourceOptions.length) return;
    if (!datasourceOptions.some((d) => d.id === datasourceId)) {
      form.setValue("datasource", datasourceOptions[0].id);
    }
  }, [isNew, datasourceOptions, datasourceId, form]);
  const sameDatasourceFactTables = factTables.filter(
    (ft) => ft.datasource === datasourceId,
  );

  const previewSql = (() => {
    if (metricType === "funnel") {
      return funnelSettings && funnelSettings.steps.length > 0
        ? getFunnelPreviewSQL({
            steps: funnelSettings.steps,
            factTable:
              getFactTableById(funnelSettings.steps[0].factTableId) ?? null,
            windowSettings,
            getFactTableById: (id) => getFactTableById(id) ?? null,
            datasourceType: datasource?.type,
          })
        : null;
    }
    if (metricType === "compound") return null;
    return getPreviewSQL({
      type: metricType,
      // Only meaningful for type === "quantile", where the form always sets
      // it - this default just satisfies the type for every other metric.
      quantileSettings: quantileSettings ?? {
        type: "event",
        quantile: 0.5,
        ignoreZeros: false,
      },
      windowSettings,
      cappingSettings,
      lowerCappingSettings: form.watch("lowerCappingSettings"),
      datasourceType: datasource?.type,
      numerator,
      denominator,
      numeratorFactTable: getFactTableById(numerator.factTableId) ?? null,
      denominatorFactTable:
        getFactTableById(denominator?.factTableId || "") ?? null,
    });
  })();

  const formTypeResult = formTypeFromStored(
    {
      metricType,
      numerator,
      denominator,
      quantileSettings,
      windowSettings: form.watch("windowSettings"),
    },
    factTable,
  );

  useEffect(() => {
    onRepresentableChange?.(formTypeResult.representable);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formTypeResult.representable]);

  // Definitions the form can't represent (spec) are opened read-only with an
  // explanation rather than coerced to the nearest type, which would silently
  // rewrite the definition on save - this applies regardless of canEdit.
  if (!formTypeResult.representable) {
    return (
      <Flex direction="column" gap="3">
        <Callout status="warning">
          This metric&apos;s definition can&apos;t be shown in this editor:{" "}
          {UNREPRESENTABLE_REASON_COPY[formTypeResult.reason]}. Edit it via the
          API, or contact support if this is unexpected.
        </Callout>
      </Flex>
    );
  }
  const formType = formTypeResult.type;

  function changeFormType(newFormType: FormMetricType) {
    const previousCapping = form.getValues("cappingSettings");
    if (newFormType !== "ratio") denominatorTableOverridden.current = false;
    const result = applyFormType(
      {
        metricType,
        numerator,
        denominator,
        quantileSettings,
        funnelSettings,
        compoundSettings,
        cappingSettings: form.watch("cappingSettings"),
        windowSettings: form.watch("windowSettings"),
      },
      newFormType,
      factTable,
      { hasCountDistinctHLL: () => hasCountDistinctHLL },
    );
    setShowCappingConversionNotice(
      previousCapping.type === "absolute" &&
        result.cappingSettings?.type === "percentile",
    );
    setShowThresholdDroppedNotice(
      formType === "threshold" &&
        (newFormType === "compound" || newFormType === "funnel"),
    );
    // One atomic reset instead of a pile of setValues - safe because nothing
    // reads form.formState.isDirty. numerator is carried over as the old
    // value rather than written through: funnel has no numerator, and
    // CreateFactMetricFormProps types it against the Standard side of a
    // discriminated union (see its own comment in services/metrics.tsx) -
    // matches today's modal, which leaves the stale ColumnRef in the form
    // and only nulls it in the submit payload.
    form.reset({
      ...form.getValues(),
      metricType: result.metricType,
      numerator: result.numerator ?? numerator,
      denominator: result.denominator ?? null,
      quantileSettings: result.quantileSettings ?? null,
      funnelSettings: result.funnelSettings ?? null,
      compoundSettings: result.compoundSettings ?? null,
      ...(result.cappingSettings && {
        cappingSettings: result.cappingSettings,
      }),
      ...(result.windowSettings && { windowSettings: result.windowSettings }),
    });
  }

  function changeFactTable(newFactTableId: string) {
    const newFactTable = getFactTableById(newFactTableId) ?? null;
    // Slices are columns of the old fact table.
    if (newFactTableId !== numerator.factTableId) {
      form.setValue("metricAutoSlices", []);
    }
    form.setValue(
      "numerator",
      onFactTableChange(numerator, newFactTable, {
        hasCountDistinctHLL: () => hasCountDistinctHLL,
      }),
    );
    if (metricType === "ratio" && !denominatorTableOverridden.current) {
      form.setValue(
        "denominator",
        onFactTableChange(
          denominator ?? { factTableId: "", column: "$$count", rowFilters: [] },
          newFactTable,
          { hasCountDistinctHLL: () => hasCountDistinctHLL },
        ),
      );
    }
  }

  function changeDatasource(newDatasourceId: string) {
    const dialect = { hasCountDistinctHLL: () => hasCountDistinctHLL };
    denominatorTableOverridden.current = false;
    form.setValue("datasource", newDatasourceId);
    form.setValue("metricAutoSlices", []);
    form.setValue("numerator", onFactTableChange(numerator, null, dialect));
    if (denominator) {
      form.setValue(
        "denominator",
        onFactTableChange(denominator, null, dialect),
      );
    }
    if (funnelSettings) {
      form.setValue("funnelSettings", {
        ...funnelSettings,
        steps: funnelSettings.steps.map((step) => ({
          ...step,
          factTableId: "",
          rowFilters: [],
        })),
      });
    }
    if (compoundSettings) {
      form.setValue("compoundSettings", {
        components: compoundSettings.components.map(() => ({
          factTableId: "",
          rowFilters: [],
        })),
      });
    }
  }
  const hasChosenFactTable =
    !!numerator.factTableId ||
    !!denominator?.factTableId ||
    !!funnelSettings?.steps.some((step) => step.factTableId) ||
    !!compoundSettings?.components.some((c) => c.factTableId);

  const isFunnel = formType === "funnel";
  const isCompound = formType === "compound";
  // Types that pick their own fact tables instead of one primary table.
  const isRatioOrFunnel = formType === "ratio" || isFunnel || isCompound;
  const primaryFactTableSelect = (
    <Select
      label="Fact table"
      placeholder="Select a fact table"
      value={primaryFactTableId}
      setValue={changeFactTable}
    >
      {sameDatasourceFactTables.map((ft) => (
        <SelectItem key={ft.id} value={ft.id}>
          {ft.name}
        </SelectItem>
      ))}
    </Select>
  );
  const thresholdValue: ThresholdBasisValue = {
    aggregateFilterColumn: numerator.aggregateFilterColumn,
    aggregateFilter: numerator.aggregateFilter,
  };
  const onThresholdChange = (v: ThresholdBasisValue) =>
    form.setValue("numerator", { ...numerator, ...v });
  const valueShape = shapeForValueType(formType);

  const grid = (
    <Grid
      columns={{ initial: "1", md: "minmax(0, 1fr) 380px" }}
      gap="4"
      className={clsx(styles.layout, panelBesidePage && styles.panelBesidePage)}
    >
      <Flex direction="column" gap="4" minWidth="0">
        <SectionFrame title="Details" slim>
          {canEdit ? (
            <>
              <SetupFieldRow
                id="metric-name-row"
                label="Name"
                htmlFor="metric-name"
                labelAlign="center"
                required
              >
                <TextField
                  id="metric-name"
                  // Editing an existing metric keeps the page where it is.
                  autoFocus={!existingMetric}
                  value={form.watch("name")}
                  onChange={(e) => form.setValue("name", e.target.value)}
                  required
                />
              </SetupFieldRow>
              <SetupFieldRow
                id="metric-description-row"
                label="Description"
                content="editor"
              >
                <AIRichTextField
                  value={form.watch("description") || ""}
                  onChange={(v) => form.setValue("description", v)}
                  autoFocus={showDescription}
                  height="xs"
                  collapsibleToolbar
                  aiSuggestFunction={
                    existingMetric ? suggestDescription : undefined
                  }
                  aiButtonText="Suggest description"
                  trackingSource="fact-metric-page"
                />
              </SetupFieldRow>
              {showTags || !!form.watch("tags")?.length ? (
                <SetupFieldRow
                  id="metric-tags-row"
                  label="Tags"
                  htmlFor="metric-tags"
                >
                  <TagsInput
                    id="metric-tags"
                    autoFocus={showTags}
                    value={form.watch("tags") || []}
                    onChange={(tags) => {
                      setShowTags(true);
                      form.setValue("tags", tags);
                    }}
                  />
                </SetupFieldRow>
              ) : (
                <SetupFieldRow label="Tags" content="text">
                  <AddLink onClick={() => setShowTags(true)}>Add tags</AddLink>
                </SetupFieldRow>
              )}
              {existingMetric && projects.length > 0 && (
                <SetupFieldRow
                  id="metric-projects-row"
                  label="Projects"
                  htmlFor="metric-projects"
                >
                  <MultiSelectField
                    id="metric-projects"
                    legacyHeight
                    aria-label="Projects"
                    placeholder="All Projects"
                    value={form.watch("projects") || []}
                    options={projectOptions}
                    onChange={(v) => form.setValue("projects", v)}
                  />
                </SetupFieldRow>
              )}
              {existingMetric && (
                <SetupFieldRow
                  id="metric-owner-row"
                  label="Owner"
                  htmlFor="metric-owner"
                  labelAlign="center"
                >
                  <SelectOwner
                    id="metric-owner"
                    label={null}
                    value={form.watch("owner") || ""}
                    onChange={(v) => form.setValue("owner", v)}
                  />
                </SetupFieldRow>
              )}
            </>
          ) : (
            <>
              <SetupFieldRow id="metric-name-row" label="Name" content="text">
                <QuickEditRow
                  label="Edit name"
                  onEdit={quickEdit?.("name")}
                  align="center"
                >
                  <Text>{form.watch("name")}</Text>
                </QuickEditRow>
              </SetupFieldRow>
              {description ? (
                <SetupFieldRow
                  id="metric-description-row"
                  label="Description"
                  content="text"
                >
                  <QuickEditRow
                    label="Edit description"
                    onEdit={quickEdit?.("description")}
                  >
                    <Box minWidth="0">
                      <Markdown>{description}</Markdown>
                    </Box>
                  </QuickEditRow>
                </SetupFieldRow>
              ) : null}
              {tags.length ? (
                <SetupFieldRow id="metric-tags-row" label="Tags" content="text">
                  <QuickEditRow
                    label="Edit tags"
                    onEdit={quickEdit?.("tags")}
                    align="center"
                  >
                    <SortedTags
                      tags={tags}
                      {...tagLinkProps("metrics")}
                      useFlex
                      shouldShowEllipsis={false}
                    />
                  </QuickEditRow>
                </SetupFieldRow>
              ) : null}
              {quickEdit && (!description || !tags.length) ? (
                // What's missing, as links into edit mode, under the values.
                <SetupFieldRow label="" content="text">
                  <Flex gap="4" wrap="wrap">
                    {!description && (
                      <AddLink onClick={quickEdit("description")}>
                        Add description
                      </AddLink>
                    )}
                    {!tags.length && (
                      <AddLink onClick={quickEdit("tags")}>Add tags</AddLink>
                    )}
                  </Flex>
                </SetupFieldRow>
              ) : null}
              {projects.length > 0 && (
                <SetupFieldRow
                  id="metric-projects-row"
                  label="Projects"
                  content="text"
                >
                  <QuickEditRow
                    label="Edit projects"
                    onEdit={quickEdit?.("projects")}
                    align="center"
                  >
                    {form.watch("projects")?.length ? (
                      <Text>
                        {form
                          .watch("projects")
                          .map((p) => getProjectById(p)?.name || p)
                          .join(", ")}
                      </Text>
                    ) : (
                      <Text fontStyle="italic">All Projects</Text>
                    )}
                  </QuickEditRow>
                </SetupFieldRow>
              )}
              <SetupFieldRow id="metric-owner-row" label="Owner" content="text">
                <QuickEditRow
                  label="Edit owner"
                  onEdit={quickEdit?.("owner")}
                  align="center"
                >
                  {form.watch("owner") ? (
                    <Owner ownerId={form.watch("owner")} gap="1" />
                  ) : (
                    <Text color="text-low">None</Text>
                  )}
                </QuickEditRow>
              </SetupFieldRow>
            </>
          )}
          {detailRows}
        </SectionFrame>

        <SectionFrame title="Metric Type" slim>
          {canEdit ? (
            <MetricTypeSelect
              value={formType}
              onChange={changeFormType}
              hasRetentionMetrics={hasCommercialFeature("retention-metrics")}
              hasFunnelMetrics={hasCommercialFeature("funnel-metrics")}
              hasCompoundMetrics={hasCommercialFeature("compound-metrics")}
              hasQuantileMetrics={hasCommercialFeature("quantile-metrics")}
              quantileAvailableForDatasource={quantileAvailableForDatasource}
            />
          ) : (
            <Flex align="center" gap="2">
              <MetricTypeIcon type={formType} small />
              <Text weight="semibold">{TYPE_LABELS[formType]}</Text>
            </Flex>
          )}
        </SectionFrame>

        {canEdit &&
          formType === "ratio" &&
          showCappingConversionNotice &&
          cappingSettings.type === "percentile" &&
          cappingSettings.value === 0 && (
            <Callout
              status="warning"
              role="status"
              action={
                <Link onClick={() => setShowCappingConversionNotice(false)}>
                  Dismiss
                </Link>
              }
            >
              Switching to ratio automatically changed absolute capping to
              percentile capping and reset the value to 0. Choose a percentile
              before saving in Advanced Settings → Analysis settings → &quot;Cap
              high values&quot; → &quot;Upper tail (ceiling percentile)&quot;.
            </Callout>
          )}

        {canEdit &&
          (formType === "compound" || formType === "funnel") &&
          showThresholdDroppedNotice && (
            <Callout
              status="warning"
              role="status"
              action={
                <Link onClick={() => setShowThresholdDroppedNotice(false)}>
                  Dismiss
                </Link>
              }
            >
              Switching to {formType} dropped the threshold comparison. Each{" "}
              {formType === "compound" ? "component" : "step"} counts a unit
              that has at least one matching event; narrow it with row filters
              instead.
            </Callout>
          )}

        <SectionFrame
          id="metric-definition-card"
          title="Definition"
          slim
          className={!canEdit && onStartEdit ? revealsQuickEdit : undefined}
          actions={
            !canEdit && onStartEdit ? (
              <CardEditButton
                onClick={() =>
                  startEditAt("metric-definition", "metric-definition-card")
                }
              />
            ) : null
          }
        >
          <Flex id="metric-definition" direction="column" gap="3">
            {canEdit && !isRatioOrFunnel && primaryFactTableSelect}
            {!canEdit && !isRatioOrFunnel && (
              <DataList
                columns={1}
                data={[
                  {
                    label: "Fact table",
                    value: <FactTableLink id={primaryFactTableId} />,
                  },
                ]}
              />
            )}

            {!isRatioOrFunnel &&
              (canEdit ? (
                factTable && (
                  <RowFilterInput
                    factTable={factTable}
                    value={numerator.rowFilters || []}
                    setValue={(rowFilters) =>
                      form.setValue("numerator", {
                        ...numerator,
                        rowFilters: reconcileInlineFilterPrompts(
                          factTable,
                          numerator.rowFilters || [],
                          rowFilters,
                        ),
                      })
                    }
                  />
                )
              ) : (
                <FilterSummary
                  rowFilters={numerator.rowFilters || []}
                  factTable={factTable}
                />
              ))}
            {formType === "threshold" && (
              <ThresholdBasisRow
                value={thresholdValue}
                onChange={onThresholdChange}
                factTable={factTable}
                canEdit={canEdit}
              />
            )}

            {formType === "retention" && (
              <RetentionFields
                windowSettings={form.watch("windowSettings")}
                onWindowSettingsChange={(v) =>
                  form.setValue("windowSettings", v)
                }
                threshold={thresholdValue}
                onThresholdChange={onThresholdChange}
                factTable={factTable}
                canEdit={canEdit}
              />
            )}

            {valueShape && (
              <ColumnSelect
                shape={valueShape}
                factTable={factTable}
                hasCountDistinctHLL={hasCountDistinctHLL}
                value={numerator.column}
                onChange={(column) => {
                  const refit = onShapeChange(
                    numerator,
                    valueShape,
                    factTable,
                    { hasCountDistinctHLL: () => hasCountDistinctHLL },
                  );
                  form.setValue("numerator", { ...refit, column });
                }}
                canEdit={canEdit}
              />
            )}

            {formType === "quantile" && quantileSettings && (
              <QuantileFields
                quantileSettings={quantileSettings}
                onQuantileSettingsChange={(v) =>
                  form.setValue("quantileSettings", v)
                }
                numerator={numerator}
                onNumeratorChange={(v: ColumnRef) =>
                  form.setValue("numerator", v)
                }
                factTable={factTable}
                hasCountDistinctHLL={hasCountDistinctHLL}
                canEdit={canEdit}
              />
            )}

            {formType === "ratio" && denominator && (
              <RatioFields
                numeratorFactTableSelect={primaryFactTableSelect}
                numerator={numerator}
                onNumeratorChange={(v: ColumnRef) =>
                  form.setValue("numerator", v)
                }
                denominator={denominator}
                onDenominatorChange={(v: ColumnRef) => {
                  if (v.factTableId !== denominator?.factTableId) {
                    denominatorTableOverridden.current = true;
                  }
                  form.setValue("denominator", v);
                }}
                factTable={factTable}
                availableFactTables={sameDatasourceFactTables}
                getFactTableById={(id) => getFactTableById(id) ?? null}
                hasCountDistinctHLL={hasCountDistinctHLL}
                canEdit={canEdit}
              />
            )}

            {isFunnel &&
              (canEdit ? (
                <FunnelStepsInput
                  value={funnelSettings ?? { steps: [] }}
                  setValue={(v) => form.setValue("funnelSettings", v)}
                  datasource={datasourceId}
                  project={project}
                />
              ) : (
                <FunnelStepsDisplay
                  funnelSettings={funnelSettings ?? { steps: [] }}
                />
              ))}

            {isCompound &&
              (canEdit ? (
                <CompoundComponentsInput
                  value={compoundSettings ?? { components: [] }}
                  setValue={(v) => form.setValue("compoundSettings", v)}
                  datasource={datasourceId}
                  project={project}
                />
              ) : (
                <CompoundComponentsDisplay
                  compoundSettings={compoundSettings ?? { components: [] }}
                />
              ))}

            {windowOk(formType) &&
              (canEdit ? (
                <MetricWindowSettingsForm
                  form={form}
                  type={metricType}
                  autoFocus={false}
                  className=""
                />
              ) : (
                <DataList
                  data={[
                    {
                      label: "Metric window",
                      value: windowSettings.type
                        ? `${windowSettings.type === "conversion" ? "Conversion" : "Lookback"}: ${windowSettings.windowValue} ${windowSettings.windowUnit}`
                        : "None",
                    },
                  ]}
                />
              ))}
          </Flex>
        </SectionFrame>
        {!isFunnel &&
          !isCompound &&
          factTable &&
          hasCommercialFeature("metric-slices") && (
            <MetricSlices
              form={form}
              factTable={factTable}
              canEdit={canEdit}
              onEdit={
                onStartEdit
                  ? () => startEditAt(AUTO_SLICES_ID, AUTO_SLICES_CARD_ID)
                  : null
              }
            />
          )}
        <AdvancedSettings
          form={form}
          formType={formType}
          canEdit={canEdit}
          onEdit={
            onStartEdit
              ? () => startEditAt(ADVANCED_FIRST_FIELD_ID, ADVANCED_CARD_ID)
              : null
          }
        />
      </Flex>

      <Flex direction="column" gap="4" minWidth="0">
        <PreviewPanel
          draft={canEdit ? form.watch() : null}
          previewSql={previewSql}
          metric={canEdit ? null : existingMetric}
        />
      </Flex>
    </Grid>
  );

  if (!isNew) return grid;
  return (
    <Flex direction="column" gap="3">
      <Flex mt="-2">
        <DataSourcePicker
          value={datasourceId}
          options={datasourceOptions}
          onChange={changeDatasource}
          // Switching clears the chosen fact tables, so confirm once there are any.
          confirmMessage={
            hasChosenFactTable
              ? (name) =>
                  `Changing the Data Source clears the fact tables you've chosen. Switch to "${name}"?`
              : null
          }
        />
      </Flex>
      {grid}
    </Flex>
  );
}
