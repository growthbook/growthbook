import { UseFormReturn } from "react-hook-form";
import { ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlus } from "react-icons/pi";
import { ColumnRef, FactMetricInterface } from "shared/types/fact-table";
import {
  CreateFactMetricFormProps,
  getInitialInlineFilters,
} from "@/services/metrics";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import { useUser } from "@/services/UserContext";
import useFullFactTable from "@/hooks/useFullFactTable";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import TextField from "@/ui/TextField";
import { Select, SelectItem } from "@/ui/Select";
import Callout from "@/ui/Callout";
import TagsInput from "@/components/Tags/TagsInput";
import FunnelStepsInput from "@/components/FactTables/FunnelStepsInput";
import CompoundComponentsInput from "@/components/FactTables/CompoundComponentsInput";
import MetricTypeSelect, {
  MetricTypeIcon,
  TYPE_DESCRIPTIONS,
  TYPE_LABELS,
} from "@/components/FactTables/MetricEditor/MetricTypeSelect";
import AdvancedSettings from "@/components/FactTables/MetricEditor/AdvancedSettings";
import MetricSlices from "@/components/FactTables/MetricEditor/MetricSlices";
import FactTableLink from "@/components/FactTables/MetricEditor/FactTableLink";
import FunnelStepsDisplay from "@/components/FactTables/MetricEditor/FunnelStepsDisplay";
import CompoundComponentsDisplay from "@/components/FactTables/MetricEditor/CompoundComponentsDisplay";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import PreviewPanel from "@/components/FactTables/MetricEditor/PreviewPanel";
import { useSuggestMetricDescription } from "@/components/FactTables/MetricEditor/useSuggestMetricDescription";
import AIRichTextField from "@/components/Markdown/AIRichTextField";
import SetupFieldRow, {
  InfoTip,
  stacksSetupRows,
} from "@/components/Experiment/TabbedPage/SetupFieldRow";
import QuickEditButton, {
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import ExperimentTextValue from "@/components/Experiment/TabbedPage/ExperimentTextValue";
import {
  getFunnelPreviewSQL,
  getPreviewSQL,
} from "@/components/FactTables/MetricEditor/previewSql";
import ColumnSelect from "@/components/FactTables/MetricEditor/ColumnSelect";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import { MetricWindowRow } from "@/components/FactTables/MetricEditor/SettingRows";
import {
  PageSection,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";
import ThresholdBasisRow, {
  ThresholdBasisValue,
} from "@/components/FactTables/MetricEditor/typeFields/ThresholdBasisRow";
import RetentionFields from "@/components/FactTables/MetricEditor/typeFields/RetentionFields";
import QuantileFields from "@/components/FactTables/MetricEditor/typeFields/QuantileFields";
import RatioFields from "@/components/FactTables/MetricEditor/typeFields/RatioFields";
import { goToField } from "@/components/FactTables/MetricEditor/goToField";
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

const DESCRIPTION_ROW_ID = "metric-description-row";
const METRIC_TYPE_ID = "metric-type";

// What the rail shows of the metric as edited, and how to edit its type.
export type RailDetailsProps = {
  type: FormMetricType | null;
  editType: (() => void) | null;
};

export default function MetricEditor({
  form,
  canEdit,
  canEditDetails = canEdit,
  onRepresentableChange,
  existingMetric,
  railDetails = null,
  onEditDetails = null,
  onEditType = null,
  previewEl,
  editBaseline = null,
}: {
  existingMetric?: FactMetricInterface | null;
  // Where the preview goes: the page's right rail.
  previewEl: HTMLElement | null;
  // Under the rail's preview, for a saved metric's details.
  railDetails?: ((props: RailDetailsProps) => ReactNode) | null;
  // The values this edit started from, which the preview compares against.
  editBaseline?: CreateFactMetricFormProps | null;
  // Opens description editing from view mode; null without edit access.
  onEditDetails?: (() => void) | null;
  // Opens full editing from view mode; null without edit access.
  onEditType?: (() => void) | null;
  form: UseFormReturn<CreateFactMetricFormProps>;
  canEdit: boolean;
  // Edits the description alone.
  canEditDetails?: boolean;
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
  } = useDefinitions();
  const changed = useUnsavedChanges();
  const { hasCommercialFeature } = useUser();
  const suggestDescription = useSuggestMetricDescription(
    existingMetric?.id ?? null,
  );
  const [showDescription, setShowDescription] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [pendingDatasource, setPendingDatasource] = useState<string | null>(
    null,
  );
  const description = form.watch("description");
  const tags = form.watch("tags") ?? [];
  // The view-mode description opens its editor where it was on screen.
  const jumpTop = useRef<number | null>(null);
  const editDescription = () => {
    setShowDescription(true);
    jumpTop.current =
      document.getElementById(DESCRIPTION_ROW_ID)?.getBoundingClientRect()
        .top ?? null;
    onEditDetails?.();
  };
  useEffect(() => {
    const top = jumpTop.current;
    if (!canEditDetails || top === null) return;
    jumpTop.current = null;
    const anchor = document.getElementById(DESCRIPTION_ROW_ID);
    if (!anchor) return;
    const pin = () =>
      window.scrollBy({
        top: anchor.getBoundingClientRect().top - top,
        // Held in place, not carried there by the page's smooth scrolling.
        behavior: "instant",
      });
    pin();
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
  }, [canEditDetails]);
  const editType =
    canEdit || onEditType
      ? () => {
          if (!canEdit) onEditType?.();
          goToField(METRIC_TYPE_ID);
        }
      : null;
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
  // The denominator is on its own table, not following the numerator's.
  const denominatorTableOverridden = useRef(false);
  // Each type's definition as the user left it, with the Auto Slices for its
  // table, so switching back restores it.
  // Only for this edit, and only on this data source.
  const leftDefinitions = useRef<
    Partial<
      Record<
        FormMetricType,
        Pick<
          CreateFactMetricFormProps,
          | "metricType"
          | "numerator"
          | "denominator"
          | "quantileSettings"
          | "funnelSettings"
          | "compoundSettings"
          | "metricAutoSlices"
        >
      >
    >
  >({});
  useEffect(() => {
    leftDefinitions.current = {};
    denominatorTableOverridden.current = false;
  }, [canEdit]);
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
  const rail =
    previewEl &&
    createPortal(
      <PreviewPanel
        draft={canEdit && formTypeResult.representable ? form.watch() : null}
        previewSql={previewSql}
        metric={existingMetric}
        baseline={editBaseline}
        details={railDetails?.({
          type: formTypeResult.representable ? formTypeResult.type : null,
          editType,
        })}
      />,
      previewEl,
    );
  if (!formTypeResult.representable) {
    return (
      <Flex direction="column" gap="3">
        <Callout status="warning">
          This metric&apos;s definition can&apos;t be shown in this editor:{" "}
          {UNREPRESENTABLE_REASON_COPY[formTypeResult.reason]}. Edit it via the
          API, or contact support if this is unexpected.
        </Callout>
        {rail}
      </Flex>
    );
  }
  const formType = formTypeResult.type;

  function changeFormType(newFormType: FormMetricType) {
    const previousCapping = form.getValues("cappingSettings");
    leftDefinitions.current[formType] = {
      metricType,
      numerator,
      denominator,
      quantileSettings,
      funnelSettings,
      compoundSettings,
      metricAutoSlices: form.getValues("metricAutoSlices"),
    };
    const left = leftDefinitions.current[newFormType];
    denominatorTableOverridden.current = false;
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
      ...left,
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
    // Its own table if chosen, or if it's on another one (a reset or draft),
    // kept so a numerator passing through its table doesn't take it along.
    denominatorTableOverridden.current ||=
      !!denominator?.factTableId &&
      denominator.factTableId !== numerator.factTableId;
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
    leftDefinitions.current = {};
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
      aria-label="Fact table"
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

  const descriptionEditor = (
    <AIRichTextField
      value={description || ""}
      onChange={(v) => form.setValue("description", v)}
      autoFocus={showDescription}
      height="xs"
      collapsibleToolbar
      aiSuggestFunction={existingMetric ? suggestDescription : undefined}
      aiButtonText="Suggest description"
      trackingSource="fact-metric-page"
    />
  );

  // Its own row, as what the definition below is.
  const typeRow = canEdit ? (
    <SetupFieldRow
      label="Metric Type"
      labelSize="lg"
      labelAlign="center"
      htmlFor={METRIC_TYPE_ID}
      changed={changed("metricType")}
    >
      <Box width={WIDE_FIELD_WIDTH}>
        <MetricTypeSelect
          id={METRIC_TYPE_ID}
          value={formType}
          onChange={changeFormType}
          hasRetentionMetrics={hasCommercialFeature("retention-metrics")}
          hasFunnelMetrics={hasCommercialFeature("funnel-metrics")}
          hasCompoundMetrics={hasCommercialFeature("compound-metrics")}
          hasQuantileMetrics={hasCommercialFeature("quantile-metrics")}
          quantileAvailableForDatasource={quantileAvailableForDatasource}
        />
      </Box>
    </SetupFieldRow>
  ) : (
    // Centred, as the icon leads the value.
    <SetupFieldRow
      label="Metric Type"
      labelSize="lg"
      content="text"
      labelAlign="center"
    >
      <Flex align="center" gap="2" className={revealsQuickEdit}>
        <MetricTypeIcon type={formType} small />
        <Text weight="semibold">{TYPE_LABELS[formType]}</Text>
        <InfoTip
          content={<Text align="left">{TYPE_DESCRIPTIONS[formType]}</Text>}
        />
        {editType ? (
          <QuickEditButton label="Edit metric type" onClick={editType} />
        ) : null}
      </Flex>
    </SetupFieldRow>
  );

  return (
    // A block, so its sections space themselves as the experiment page's do.
    <Box {...stacksSetupRows}>
      {isNew ? (
        <PageSection name="details" title="Details" first>
          <SetupFieldRow
            label="Name"
            htmlFor="metric-name"
            labelAlign="center"
            required
          >
            <TextField
              id="metric-name"
              autoFocus
              value={form.watch("name")}
              onChange={(e) => form.setValue("name", e.target.value)}
              required
            />
          </SetupFieldRow>
          <SetupFieldRow label="Description" content="editor">
            {descriptionEditor}
          </SetupFieldRow>
          {showTags || tags.length ? (
            <SetupFieldRow label="Tags" htmlFor="metric-tags">
              <Box width={WIDE_FIELD_WIDTH}>
                <TagsInput
                  id="metric-tags"
                  autoFocus={showTags}
                  value={tags}
                  onChange={(tags) => {
                    setShowTags(true);
                    form.setValue("tags", tags);
                  }}
                />
              </Box>
            </SetupFieldRow>
          ) : (
            <SetupFieldRow label="Tags" content="text">
              <AddLink onClick={() => setShowTags(true)}>Add tags</AddLink>
            </SetupFieldRow>
          )}
          <SetupFieldRow label="Data Source" labelAlign="center">
            <Box width={WIDE_FIELD_WIDTH}>
              <Select
                aria-label="Data Source"
                placeholder="Select a Data Source"
                value={datasourceId}
                setValue={(id) =>
                  // Switching clears the chosen fact tables, so confirm once there are any.
                  hasChosenFactTable
                    ? setPendingDatasource(id)
                    : changeDatasource(id)
                }
              >
                {datasourceOptions.map((ds) => (
                  <SelectItem key={ds.id} value={ds.id}>
                    {ds.name}
                  </SelectItem>
                ))}
              </Select>
            </Box>
          </SetupFieldRow>
        </PageSection>
      ) : (
        // A saved metric's other details are in the rail, under the preview.
        <PageSection name="details" first>
          <SetupFieldRow
            id={DESCRIPTION_ROW_ID}
            label="Description"
            labelSize="lg"
            changed={changed("description")}
            content={canEditDetails ? "control" : "text"}
            // One line with its pencil, so the label centres on it.
            labelAlign={!canEditDetails && !description ? "center" : "top"}
          >
            {canEditDetails ? (
              descriptionEditor
            ) : onEditDetails ? (
              <Flex
                align={description ? "start" : "center"}
                gap="2"
                className={revealsQuickEdit}
              >
                <Box minWidth="0">
                  <ExperimentTextValue
                    field="description"
                    value={description || ""}
                  />
                </Box>
                <QuickEditButton
                  label="Edit description"
                  onClick={editDescription}
                />
              </Flex>
            ) : (
              <ExperimentTextValue
                field="description"
                value={description || ""}
              />
            )}
          </SetupFieldRow>
        </PageSection>
      )}
      {pendingDatasource ? (
        <ModalStandard
          trackingEventModalType=""
          header="Change Data Source"
          open
          close={() => setPendingDatasource(null)}
          cta="Change"
          ctaColor="violet"
          submit={() => changeDatasource(pendingDatasource)}
        >
          Changing the Data Source clears the fact tables you&apos;ve chosen.
          Switch to &quot;
          {datasourceOptions.find((d) => d.id === pendingDatasource)?.name}
          &quot;?
        </ModalStandard>
      ) : null}

      <PageSection name="type">{typeRow}</PageSection>

      <PageSection name="definition" title="Definition">
        {canEdit &&
          formType === "ratio" &&
          showCappingConversionNotice &&
          cappingSettings.type === "percentile" &&
          cappingSettings.value === 0 && (
            <Callout
              mb="2"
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
              under Advanced → Analysis → &quot;Cap high values&quot; before
              saving.
            </Callout>
          )}

        {canEdit &&
          (formType === "compound" || formType === "funnel") &&
          showThresholdDroppedNotice && (
            <Callout
              mb="2"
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

        {!isRatioOrFunnel &&
          (canEdit ? (
            <SetupFieldRow
              label="Fact table"
              labelAlign="center"
              changed={changed("numerator.factTableId")}
            >
              <Box width={WIDE_FIELD_WIDTH}>{primaryFactTableSelect}</Box>
            </SetupFieldRow>
          ) : (
            <SetupFieldRow label="Fact table" content="text">
              <FactTableLink id={primaryFactTableId} />
            </SetupFieldRow>
          ))}

        {!isRatioOrFunnel && (
          <RowFilterRow
            value={numerator.rowFilters || []}
            onChange={(rowFilters) =>
              form.setValue("numerator", { ...numerator, rowFilters })
            }
            factTable={factTable}
            canEdit={canEdit}
            changed={changed("numerator.rowFilters")}
          />
        )}
        {formType === "threshold" && (
          <SetupFieldRow
            label="Threshold"
            content={canEdit ? "field" : "text"}
            changed={changed(
              "numerator.aggregateFilter",
              "numerator.aggregateFilterColumn",
            )}
          >
            <ThresholdBasisRow
              inline
              value={thresholdValue}
              onChange={onThresholdChange}
              factTable={factTable}
              canEdit={canEdit}
            />
          </SetupFieldRow>
        )}

        {formType === "retention" && (
          <RetentionFields
            windowSettings={form.watch("windowSettings")}
            onWindowSettingsChange={(v) => form.setValue("windowSettings", v)}
            threshold={thresholdValue}
            onThresholdChange={onThresholdChange}
            factTable={factTable}
            canEdit={canEdit}
          />
        )}

        {valueShape && (
          <ColumnSelect
            row
            shape={valueShape}
            factTable={factTable}
            hasCountDistinctHLL={hasCountDistinctHLL}
            value={numerator.column}
            onChange={(column) => {
              const refit = onShapeChange(numerator, valueShape, factTable, {
                hasCountDistinctHLL: () => hasCountDistinctHLL,
              });
              form.setValue("numerator", { ...refit, column });
            }}
            canEdit={canEdit}
            changed={changed("numerator.column", "numerator.aggregation")}
          />
        )}

        {formType === "quantile" && quantileSettings && (
          <QuantileFields
            quantileSettings={quantileSettings}
            onQuantileSettingsChange={(v) =>
              form.setValue("quantileSettings", v)
            }
            numerator={numerator}
            onNumeratorChange={(v: ColumnRef) => form.setValue("numerator", v)}
            factTable={factTable}
            hasCountDistinctHLL={hasCountDistinctHLL}
            canEdit={canEdit}
          />
        )}

        {formType === "ratio" && denominator && (
          <RatioFields
            numeratorFactTableSelect={primaryFactTableSelect}
            numerator={numerator}
            onNumeratorChange={(v: ColumnRef) => form.setValue("numerator", v)}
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
              layout="rows"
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

        {windowOk(formType) && (
          // Set apart from the metric's part cards, as it applies to all.
          <Box mt={isRatioOrFunnel ? "3" : "0"}>
            <MetricWindowRow
              windowSettings={form.watch("windowSettings")}
              edit={
                canEdit
                  ? {
                      setType: (v) => form.setValue("windowSettings.type", v),
                      setUnit: (v) =>
                        form.setValue("windowSettings.windowUnit", v),
                      valueProps: form.register("windowSettings.windowValue", {
                        valueAsNumber: true,
                      }),
                    }
                  : undefined
              }
            />
          </Box>
        )}
      </PageSection>
      {!isFunnel &&
        !isCompound &&
        factTable &&
        hasCommercialFeature("metric-slices") && (
          <MetricSlices form={form} factTable={factTable} canEdit={canEdit} />
        )}
      <AdvancedSettings form={form} formType={formType} canEdit={canEdit} />
      {rail}
    </Box>
  );
}
