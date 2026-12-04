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
import Markdown from "@/components/Markdown/Markdown";
import MultiSelectField from "@/ui/MultiSelectField";
import SelectOwner from "@/components/Owner/SelectOwner";
import Owner from "@/components/Avatar/Owner";
import SortedTags from "@/components/Tags/SortedTags";
import { tagLinkProps } from "@/services/search";
import useProjectOptions from "@/hooks/useProjectOptions";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { QuickEditRow } from "@/components/Experiment/TabbedPage/QuickEditButton";
import {
  getFunnelPreviewSQL,
  getPreviewSQL,
} from "@/components/FactTables/MetricEditor/previewSql";
import ColumnSelect from "@/components/FactTables/MetricEditor/ColumnSelect";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import MetricWindowRow from "@/components/FactTables/MetricEditor/MetricWindowRow";
import {
  FIELD_WIDTH,
  PageSection,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";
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
  canEditDetails = canEdit,
  onRepresentableChange,
  existingMetric,
  detailRows = null,
  onEditDetails = null,
  previewEl,
}: {
  existingMetric?: FactMetricInterface | null;
  // Where the preview goes: the page's right rail.
  previewEl: HTMLElement | null;
  // More rows for the Details card, after the form's own.
  detailRows?: ReactNode;
  // Opens details editing from a view-mode pencil; null without edit access.
  onEditDetails?: (() => void) | null;
  form: UseFormReturn<CreateFactMetricFormProps>;
  canEdit: boolean;
  // The Details card alone, as when only its fields are being edited.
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
    projects,
    getProjectById,
  } = useDefinitions();
  const changed = useUnsavedChanges();
  const { hasCommercialFeature } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const projectOptions = useProjectOptions(
    (p) => permissionsUtil.canUpdateFactMetric({ projects: [p] }, {}),
    existingMetric?.projects ?? [],
  );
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
  // A view-mode row or link opens details editing with its field focused, and
  // its row kept where it was on screen.
  const jump = useRef<{ focusId: string; top: number | null } | null>(null);
  const quickEdit = onEditDetails
    ? (field: DetailField) => () => {
        if (field === "description") setShowDescription(true);
        if (field === "tags") setShowTags(true);
        const focusId = DETAIL_FIELD_IDS[field];
        const row = document.getElementById(`${focusId}-row`);
        jump.current = {
          focusId,
          top: row ? row.getBoundingClientRect().top : null,
        };
        onEditDetails();
      }
    : null;
  useEffect(() => {
    const target = jump.current;
    if (!canEditDetails || !target) return;
    jump.current = null;
    // The field itself, or the first control in it. The description's editor
    // takes focus itself as it mounts.
    const el = document.getElementById(target.focusId);
    const control = el?.matches("input, textarea, button")
      ? el
      : el?.querySelector<HTMLElement>("input, textarea, button");
    control?.focus({ preventScroll: true });
    const anchor = document.getElementById(`${target.focusId}-row`);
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
    // middle.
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
  }, [canEditDetails]);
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
  // Each type's definition as the user left it, so switching back restores it.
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
        >
      >
    >
  >({});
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
    leftDefinitions.current[formType] = {
      metricType,
      numerator,
      denominator,
      quantileSettings,
      funnelSettings,
      compoundSettings,
    };
    const left = leftDefinitions.current[newFormType];
    denominatorTableOverridden.current =
      !!left?.denominator?.factTableId &&
      left.denominator.factTableId !== left.numerator.factTableId;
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

  return (
    <>
      <PageSection title="Details" first>
        {canEditDetails ? (
          <>
            <SetupFieldRow
              id="metric-name-row"
              label="Name"
              changed={changed("name")}
              htmlFor="metric-name"
              labelAlign="center"
              required
            >
              <Box maxWidth={WIDE_FIELD_WIDTH}>
                <TextField
                  id="metric-name"
                  // Editing an existing metric keeps the page where it is.
                  autoFocus={!existingMetric}
                  value={form.watch("name")}
                  onChange={(e) => form.setValue("name", e.target.value)}
                  required
                />
              </Box>
            </SetupFieldRow>
            <SetupFieldRow
              id="metric-description-row"
              label="Description"
              changed={changed("description")}
              content="editor"
            >
              <Box maxWidth={WIDE_FIELD_WIDTH}>
                <AIRichTextField
                  value={description || ""}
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
              </Box>
            </SetupFieldRow>
            {showTags || tags.length ? (
              <SetupFieldRow
                id="metric-tags-row"
                label="Tags"
                changed={changed("tags")}
                htmlFor="metric-tags"
              >
                <Box maxWidth={WIDE_FIELD_WIDTH}>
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
            {existingMetric && projects.length > 0 && (
              <SetupFieldRow
                id="metric-projects-row"
                label="Projects"
                changed={changed("projects")}
                htmlFor="metric-projects"
              >
                <Box maxWidth={WIDE_FIELD_WIDTH}>
                  <MultiSelectField
                    id="metric-projects"
                    legacyHeight
                    aria-label="Projects"
                    placeholder="All Projects"
                    value={form.watch("projects") || []}
                    options={projectOptions}
                    onChange={(v) => form.setValue("projects", v)}
                  />
                </Box>
              </SetupFieldRow>
            )}
            {existingMetric && (
              <SetupFieldRow
                id="metric-owner-row"
                label="Owner"
                changed={changed("owner")}
                htmlFor="metric-owner"
                labelAlign="center"
              >
                <Box maxWidth={WIDE_FIELD_WIDTH}>
                  <SelectOwner
                    id="metric-owner"
                    label={null}
                    value={form.watch("owner") || ""}
                    onChange={(v) => form.setValue("owner", v)}
                  />
                </Box>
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
        {isNew ? (
          <SetupFieldRow label="Data source" labelAlign="center">
            <Box width={FIELD_WIDTH}>
              <Select
                aria-label="Data source"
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
        ) : (
          detailRows
        )}
      </PageSection>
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

      <PageSection title="Definition">
        <Box mb="3">
          {canEdit ? (
            <SetupFieldRow
              label="Type"
              labelAlign="center"
              changed={changed("metricType")}
            >
              <Box flexGrow="1" maxWidth={WIDE_FIELD_WIDTH}>
                <MetricTypeSelect
                  value={formType}
                  onChange={changeFormType}
                  hasRetentionMetrics={hasCommercialFeature(
                    "retention-metrics",
                  )}
                  hasFunnelMetrics={hasCommercialFeature("funnel-metrics")}
                  hasCompoundMetrics={hasCommercialFeature("compound-metrics")}
                  hasQuantileMetrics={hasCommercialFeature("quantile-metrics")}
                  quantileAvailableForDatasource={
                    quantileAvailableForDatasource
                  }
                />
              </Box>
            </SetupFieldRow>
          ) : (
            <SetupFieldRow label="Type" content="text">
              <Flex align="center" gap="2">
                <MetricTypeIcon type={formType} small />
                <Text weight="semibold">{TYPE_LABELS[formType]}</Text>
              </Flex>
            </SetupFieldRow>
          )}
        </Box>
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
              before saving in Advanced Settings → Analysis settings → &quot;Cap
              high values&quot; → &quot;Upper tail (ceiling percentile)&quot;.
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
              <Box width={FIELD_WIDTH}>{primaryFactTableSelect}</Box>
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
            <MetricWindowRow form={form} canEdit={canEdit} />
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
      {previewEl &&
        createPortal(
          <PreviewPanel
            draft={canEdit ? form.watch() : null}
            previewSql={previewSql}
            metric={existingMetric}
          />,
          previewEl,
        )}
    </>
  );
}
