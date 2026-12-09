import { useState } from "react";
import { UseFormReturn, useFieldArray } from "react-hook-form";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import { PiCheck, PiCopy, PiPlus, PiX } from "react-icons/pi";
import { MetricInterface, MetricType, Operator } from "shared/types/metric";
import { DEFAULT_PROPER_PRIOR_STDDEV } from "shared/constants";
import { isBinomialMetric } from "shared/experiments";
import Link from "@/ui/Link";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import TextField from "@/ui/TextField";
import MultiSelectField from "@/ui/MultiSelectField";
import SegmentedControl from "@/ui/SegmentedControl";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getMetricFormatter } from "@/services/metrics";
import { getInitialMetricQuery } from "@/services/datasources";
import { useCurrency } from "@/hooks/useCurrency";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import EditSqlModal from "@/components/SchemaBrowser/EditSqlModal";
import { googleAnalyticsMetricOptions } from "@/components/Metrics/GoogleAnalyticsMetrics";
import InlineCode from "@/components/SyntaxHighlighting/InlineCode";
import AdvancedSection from "@/components/AdvancedSection";
import CornerActions, {
  CopyCornerButton,
  FullscreenCornerButton,
} from "@/components/Features/CornerActions";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import QuickEditButton, {
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import { SettingsCard } from "@/components/Experiment/TabbedPage/AnalysisPlanAdvanced";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import {
  FIELD_WIDTH,
  Muted,
  PageSection,
  sectionTransitionProps,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";
import {
  conditionOperators,
  MetricSettingsFormValues,
  usesEventName,
  usesValueColumn,
} from "@/components/Metrics/MetricForm";
import { FactCappingTailEditor } from "@/components/Metrics/MetricForm/MetricCappingSettingsForm";
import {
  cappingText,
  cupedText,
  CupedRow,
  MetricDelayRow,
  MetricGoalRow,
  MetricWindowRow,
  NumberSettingRow,
  OrgDefault,
  percentFormatter,
  PRIOR_TIP,
  priorSummary,
  PriorRow,
  useOrgCupedText,
  ValueRow,
} from "@/components/FactTables/MetricEditor/SettingRows";
import styles from "./LegacyMetricSections.module.scss";

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const METRIC_TYPES: MetricType[] = ["binomial", "count", "duration", "revenue"];

// A select option can't have an empty value.
const NONE = "none";

// What an edit can change, as the save bar lists it.
export const LEGACY_METRIC_CHANGES: { label: string; paths: string[] }[] = [
  { label: "Name", paths: ["name"] },
  { label: "Description", paths: ["description"] },
  { label: "Type", paths: ["type"] },
  {
    label: "Query",
    paths: [
      "queryFormat",
      "sql",
      "table",
      "column",
      "conditions",
      "timestampColumn",
      "eventName",
      "valueColumn",
      "aggregation",
    ],
  },
  { label: "Identifier types", paths: ["userIdTypes", "userIdColumns"] },
  { label: "Denominator", paths: ["denominator"] },
  {
    label: "Metric window",
    paths: [
      "windowSettings.type",
      "windowSettings.windowValue",
      "windowSettings.windowUnit",
    ],
  },
  {
    label: "Metric delay",
    paths: ["windowSettings.delayValue", "windowSettings.delayUnit"],
  },
  { label: "Metric goal", paths: ["inverse"] },
  { label: "Capping", paths: ["cappingSettings"] },
  { label: "Converted users only", paths: ["ignoreNulls"] },
  { label: "Target MDE", paths: ["targetMDE"] },
  { label: "Prior", paths: ["priorSettings"] },
  {
    label: "CUPED",
    paths: [
      "regressionAdjustmentOverride",
      "regressionAdjustmentEnabled",
      "regressionAdjustmentDays",
    ],
  },
  { label: "Min metric total", paths: ["minSampleSize"] },
  { label: "Max percent change", paths: ["maxPercentChange"] },
  { label: "Min percent change", paths: ["minPercentChange"] },
];

// Code edited in place, or printed on the same white surface to read, with
// copy and fullscreen buttons either way.
function CodeValue({
  label,
  language,
  value,
  setValue,
  editing,
  minLines = 3,
  placeholder,
  onEditFullscreen,
}: {
  label: string;
  language: "sql" | "javascript";
  value: string;
  setValue: (value: string) => void;
  editing: boolean;
  minLines?: number;
  placeholder?: string;
  // Opens its own editor in place of the plain fullscreen one.
  onEditFullscreen?: () => void;
}) {
  const [fullscreen, setFullscreen] = useState(false);
  const { performCopy, copySuccess } = useCopyToClipboard({ timeout: 800 });

  const printed = (
    <Box className={styles.printedCode}>
      <InlineCode language={language} code={value} />
    </Box>
  );
  const modal = fullscreen ? (
    <ModalStandard
      trackingEventModalType=""
      open
      header={label}
      size="max"
      close={() => setFullscreen(false)}
      closeCta="Close"
      // The editor has its own copy button.
      secondaryAction={
        editing ? undefined : (
          <Button
            variant="outline"
            icon={copySuccess ? <PiCheck /> : <PiCopy />}
            onClick={() => {
              if (!copySuccess) performCopy(value);
            }}
          >
            {copySuccess ? "Copied" : "Copy"}
          </Button>
        )
      }
    >
      {editing ? (
        <CodeTextArea
          language={language}
          value={value}
          setValue={setValue}
          matchValueDisplay
          showCopyButton
          minLines={20}
          maxLines={60}
          placeholder={placeholder}
        />
      ) : (
        printed
      )}
    </ModalStandard>
  ) : null;

  if (!editing) {
    return (
      <>
        <CornerActions
          // Inset as a framed value's are (EditableValueFrame's tall actions,
          // plus its frame's overhang).
          overlay={{ revealOnHover: true, style: { bottom: 5, right: 15 } }}
          oneLine={!value.includes("\n")}
          actions={
            <>
              <CopyCornerButton
                copied={copySuccess}
                onCopy={() => performCopy(value)}
              />
              <FullscreenCornerButton onClick={() => setFullscreen(true)} />
            </>
          }
        >
          {printed}
        </CornerActions>
        {modal}
      </>
    );
  }
  return (
    <>
      <CodeTextArea
        language={language}
        value={value}
        setValue={setValue}
        matchValueDisplay
        // Its first line where the printed code's is, on the label's baseline.
        paddingTop={5}
        minLines={minLines}
        maxLines={30}
        placeholder={placeholder}
        showCopyButton
        showFullscreenButton
        onRequestFullscreen={onEditFullscreen ?? (() => setFullscreen(true))}
      />
      {modal}
    </>
  );
}

// A legacy metric's definition and advanced settings, read as text or, while
// editing, as the fact metric page's own controls.
export default function LegacyMetricSections({
  metric,
  form,
  editing,
  onEditType = null,
}: {
  metric: MetricInterface;
  form: UseFormReturn<MetricSettingsFormValues>;
  editing: boolean;
  // Opens editing at the type, beside it while viewing.
  onEditType?: (() => void) | null;
}) {
  const { getDatasourceById, getMetricById, metrics } = useDefinitions();
  const displayCurrency = useCurrency();
  const {
    metricDefaults,
    getMinSampleSizeForMetric,
    getMinPercentageChangeForMetric,
    getMaxPercentageChangeForMetric,
    getTargetMDEForMetric,
  } = useOrganizationMetricDefaults();
  const changed = useUnsavedChanges();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [sqlEditorOpen, setSqlEditorOpen] = useState(false);
  const [confirmSqlReset, setConfirmSqlReset] = useState(false);
  const conditions = useFieldArray({
    control: form.control,
    name: "conditions",
  });

  const datasource = metric.datasource
    ? getDatasourceById(metric.datasource)
    : null;
  const supportsSQL = datasource?.properties?.queryLanguage === "sql";
  const supportsJS = datasource?.properties?.queryLanguage === "javascript";
  const capSupported = !!datasource?.properties?.metricCaps;

  // While editing, the form's values; otherwise the saved metric's.
  const values = form.watch();
  const type = editing ? values.type : metric.type;
  const binomial = type === "binomial";
  const queryFormat = editing
    ? values.queryFormat
    : metric.queryFormat || (metric.sql ? "sql" : "builder");
  const sqlMode = supportsSQL && queryFormat === "sql";
  const sql = editing ? values.sql : metric.sql || "";
  const userIdTypes = editing ? values.userIdTypes : metric.userIdTypes || [];
  const denominatorId = editing ? values.denominator : metric.denominator;
  const denominator = denominatorId
    ? metrics.find((m) => m.id === denominatorId)
    : undefined;
  const aggregation = editing ? values.aggregation : metric.aggregation;
  const cupedUnavailableReason =
    denominator && !isBinomialMetric(denominator)
      ? `Not available for non-fact ratio metrics with ${denominator.type} denominators`
      : aggregation
        ? "Not available for metrics with custom aggregations"
        : null;

  const denominatorOptions = metrics.filter(
    (m) =>
      m.id !== metric.id &&
      m.datasource === metric.datasource &&
      // A binomial denominator makes a funnel; a count one, without its own
      // denominator, a ratio.
      (m.type === "binomial" || (!binomial && !m.denominator)),
  );
  const identifierOptions = (datasource?.settings?.userIdTypes || []).map(
    ({ userIdType }) => ({ value: userIdType, label: userIdType }),
  );

  const defaultSql = (t: MetricType) =>
    datasource && supportsSQL ? getInitialMetricQuery(datasource, t) : null;
  const resetSql = (t: MetricType) => {
    const initial = defaultSql(t);
    if (!initial) return;
    form.setValue("userIdTypes", initial[0]);
    form.setValue("sql", initial[1]);
  };
  // Untouched SQL follows the type; edited SQL is left alone.
  const sqlIsDefault =
    !values.sql || values.sql === defaultSql(values.type)?.[1];

  const setType = (t: MetricType) => {
    if (sqlMode && sqlIsDefault) resetSql(t);
    form.setValue("type", t);
    if (t === "count") {
      form.setValue("valueColumn", "1");
    } else if (values.valueColumn === "1") {
      // 1 only counts rows, so it doesn't carry over to other types.
      form.setValue("valueColumn", "");
    }
    if (t === "binomial") form.setValue("ignoreNulls", false);
    if (
      datasource?.type === "google_analytics" &&
      !googleAnalyticsMetricOptions(t).some((o) => o.value === values.table)
    ) {
      form.setValue("table", "");
    }
  };

  const textField = (
    label: string,
    name: "table" | "column" | "timestampColumn" | "eventName" | "valueColumn",
    placeholder?: string,
  ) => (
    <SetupFieldRow
      label={label}
      content="field"
      htmlFor={`metric-${name}`}
      changed={changed(name)}
    >
      <Box width={WIDE_FIELD_WIDTH}>
        <TextField
          id={`metric-${name}`}
          placeholder={placeholder}
          {...form.register(name)}
        />
      </Box>
    </SetupFieldRow>
  );

  const identifierTypes = editing ? (
    <SetupFieldRow
      label="Identifier types"
      content="field"
      htmlFor="metric-identifier-types"
      changed={changed("userIdTypes")}
    >
      <Box width={WIDE_FIELD_WIDTH}>
        <MultiSelectField
          id="metric-identifier-types"
          value={values.userIdTypes}
          onChange={(types) => form.setValue("userIdTypes", types)}
          options={identifierOptions}
        />
      </Box>
    </SetupFieldRow>
  ) : userIdTypes.length ? (
    <ValueRow label="Identifier types">{userIdTypes.join(", ")}</ValueRow>
  ) : null;

  const sqlRows = (
    <>
      {identifierTypes}
      {editing
        ? usesEventName(sql) &&
          textField("Event name", "eventName", metric.name)
        : metric.templateVariables?.eventName && (
            <ValueRow label="Event name">
              <Text mono>{metric.templateVariables.eventName}</Text>
            </ValueRow>
          )}
      {!binomial &&
        usesValueColumn(sql) &&
        (editing
          ? textField("Value column", "valueColumn")
          : metric.templateVariables?.valueColumn && (
              <ValueRow label="Value column">
                <Text mono>{metric.templateVariables.valueColumn}</Text>
              </ValueRow>
            ))}
      <SetupFieldRow label="SQL" content="field" changed={changed("sql")}>
        <CodeValue
          label="SQL"
          language="sql"
          value={sql}
          setValue={(v) => form.setValue("sql", v)}
          editing={editing}
          minLines={10}
          onEditFullscreen={() => setSqlEditorOpen(true)}
        />
        {editing && !sqlIsDefault ? (
          <Box mt="2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmSqlReset(true)}
            >
              Reset to default SQL
            </Button>
          </Box>
        ) : null}
      </SetupFieldRow>
      {!binomial && (editing || aggregation) ? (
        <SetupFieldRow
          label="User value aggregation"
          content="field"
          changed={changed("aggregation")}
        >
          <CodeValue
            label="User value aggregation"
            language="sql"
            value={aggregation || ""}
            setValue={(v) => form.setValue("aggregation", v)}
            editing={editing}
            minLines={1}
            placeholder="SUM(value)"
          />
        </SetupFieldRow>
      ) : null}
    </>
  );

  const conditionRows = editing ? (
    capSupported ? (
      <SetupFieldRow
        label="Conditions"
        changed={changed("conditions")}
        // Level with the first condition, or with Add condition when there's none.
        {...(conditions.fields.length
          ? { content: "field" as const }
          : { labelAlign: "center" as const })}
      >
        <Flex direction="column" gap="2" align="start">
          {conditions.fields.map((field, i) => (
            <Flex key={field.id} align="center" gap="2" width="100%">
              {i > 0 && <Text>AND</Text>}
              <Box flexGrow="1" minWidth="0">
                <TextField
                  aria-label={`Condition ${i + 1} column`}
                  placeholder="Column"
                  {...form.register(`conditions.${i}.column`)}
                />
              </Box>
              <Box flexGrow="1" minWidth="0">
                <Select
                  aria-label={`Condition ${i + 1} operator`}
                  value={values.conditions[i]?.operator ?? "="}
                  setValue={(v) =>
                    form.setValue(`conditions.${i}.operator`, v as Operator)
                  }
                >
                  {conditionOperators(supportsJS).map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </Select>
              </Box>
              <Box flexGrow="1" minWidth="0">
                <TextField
                  aria-label={`Condition ${i + 1} value`}
                  placeholder="Value"
                  multiline={values.conditions[i]?.operator === "=>"}
                  {...form.register(`conditions.${i}.value`)}
                />
              </Box>
              <IconButton
                type="button"
                variant="ghost"
                color="gray"
                aria-label={`Remove condition ${i + 1}`}
                ml="1"
                onClick={() => conditions.remove(i)}
              >
                <PiX />
              </IconButton>
            </Flex>
          ))}
          <Button
            size="sm"
            variant="ghost"
            icon={<PiPlus size={14} />}
            onClick={() =>
              conditions.append({ column: "", operator: "=", value: "" })
            }
          >
            Add condition
          </Button>
        </Flex>
      </SetupFieldRow>
    ) : null
  ) : metric.conditions?.length ? (
    <ValueRow label="Conditions">
      <Flex direction="column" gap="1">
        {metric.conditions.map((c, i) => (
          <Text mono key={i}>
            {`${c.column} ${c.operator} "${c.value}"`}
          </Text>
        ))}
      </Flex>
    </ValueRow>
  ) : null;

  const builderRows = (
    <>
      {editing ? (
        textField(supportsSQL ? "Table name" : "Event name", "table")
      ) : (
        <ValueRow label={supportsSQL ? "Table name" : "Event name"}>
          <Text mono>{metric.table}</Text>
        </ValueRow>
      )}
      {conditionRows}
      {!binomial &&
        supportsSQL &&
        (editing ? (
          textField("Column", "column")
        ) : metric.column ? (
          <ValueRow label="Column">
            <Text mono>{metric.column}</Text>
          </ValueRow>
        ) : null)}
      {!binomial && !supportsSQL && (editing || metric.column) ? (
        <SetupFieldRow
          label="Event value expression"
          content="field"
          changed={changed("column")}
        >
          <CodeValue
            label="Event value expression"
            language="javascript"
            value={editing ? values.column : metric.column || ""}
            setValue={(v) => form.setValue("column", v)}
            editing={editing}
            minLines={1}
          />
        </SetupFieldRow>
      ) : null}
      {!binomial && !supportsSQL && (editing || aggregation) ? (
        <SetupFieldRow
          label="User value aggregation"
          content="field"
          changed={changed("aggregation")}
        >
          <CodeValue
            label="User value aggregation"
            language="javascript"
            value={aggregation || ""}
            setValue={(v) => form.setValue("aggregation", v)}
            editing={editing}
            minLines={1}
            placeholder="sum(values)"
          />
        </SetupFieldRow>
      ) : null}
      {supportsSQL &&
        (editing ? (
          textField("Timestamp column", "timestampColumn", "received_at")
        ) : (
          <ValueRow label="Timestamp column">
            <Text mono>{metric.timestampColumn}</Text>
          </ValueRow>
        ))}
      {supportsSQL && editing ? (
        <>
          {identifierTypes}
          {values.userIdTypes.map((idType) => (
            <SetupFieldRow
              key={idType}
              label={`${idType} column`}
              content="field"
              htmlFor={`metric-id-column-${idType}`}
              changed={changed(`userIdColumns.${idType}`)}
            >
              <Box width={WIDE_FIELD_WIDTH}>
                <TextField
                  id={`metric-id-column-${idType}`}
                  placeholder={idType}
                  value={values.userIdColumns[idType] || ""}
                  onChange={(e) =>
                    form.setValue("userIdColumns", {
                      ...values.userIdColumns,
                      [idType]: e.target.value,
                    })
                  }
                />
              </Box>
            </SetupFieldRow>
          ))}
        </>
      ) : supportsSQL && userIdTypes.length ? (
        <ValueRow label="Identifier columns">
          <Flex direction="column" gap="1">
            {userIdTypes.map((idType) => (
              <Text key={idType}>
                {idType}:{" "}
                <Text mono>{metric.userIdColumns?.[idType] || idType}</Text>
              </Text>
            ))}
          </Flex>
        </ValueRow>
      ) : null}
    </>
  );

  const windowSettings = editing
    ? values.windowSettings
    : metric.windowSettings;

  const typeSection = (
    <PageSection name="type">
      {editing ? (
        <SetupFieldRow
          label="Metric Type"
          labelSize="lg"
          labelAlign="center"
          htmlFor="metric-type"
          changed={changed("type")}
        >
          <Box width={FIELD_WIDTH}>
            <Select
              id="metric-type"
              value={values.type}
              setValue={(v) => setType(v as MetricType)}
            >
              {METRIC_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {capitalize(t)}
                </SelectItem>
              ))}
            </Select>
          </Box>
        </SetupFieldRow>
      ) : (
        <SetupFieldRow
          label="Metric Type"
          labelSize="lg"
          content="text"
          labelAlign="center"
        >
          <Flex align="center" gap="2" className={revealsQuickEdit}>
            <Text weight="semibold">{capitalize(metric.type)}</Text>
            {onEditType ? (
              <QuickEditButton label="Edit metric type" onClick={onEditType} />
            ) : null}
          </Flex>
        </SetupFieldRow>
      )}
    </PageSection>
  );

  const definition = (
    <PageSection name="definition" title="Definition">
      <ValueRow label="Data Source">
        {datasource ? (
          <Link href={`/datasources/${datasource.id}`}>{datasource.name}</Link>
        ) : (
          <Muted>None</Muted>
        )}
      </ValueRow>
      {datasource?.type === "google_analytics" &&
        (editing ? (
          <SetupFieldRow
            label="GA metric"
            content="field"
            htmlFor="metric-ga-metric"
            changed={changed("table")}
          >
            <Box width={WIDE_FIELD_WIDTH}>
              <Select
                id="metric-ga-metric"
                placeholder="Choose..."
                value={values.table}
                setValue={(v) => form.setValue("table", v)}
              >
                {googleAnalyticsMetricOptions(values.type).map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </Select>
            </Box>
          </SetupFieldRow>
        ) : (
          <ValueRow label="GA metric">
            {googleAnalyticsMetricOptions(metric.type).find(
              (o) => o.value === metric.table,
            )?.label ?? metric.table}
          </ValueRow>
        ))}
      {editing && supportsSQL && datasource?.properties?.hasSettings ? (
        <SetupFieldRow
          label="Query format"
          content="field"
          changed={changed("queryFormat")}
        >
          <SegmentedControl
            aria-label="Query format"
            value={values.queryFormat}
            setValue={(v) => {
              form.setValue("queryFormat", v);
              if (v === "sql" && !values.sql) resetSql(values.type);
            }}
            options={[
              { value: "sql", label: "SQL" },
              { value: "builder", label: "Query builder" },
            ]}
          />
        </SetupFieldRow>
      ) : null}
      {datasource?.properties?.hasSettings &&
        (sqlMode && (editing || sql) ? sqlRows : builderRows)}
      {!sqlMode ? null : editing ? (
        <SetupFieldRow
          label="Denominator"
          content="field"
          htmlFor="metric-denominator"
          changed={changed("denominator")}
        >
          <Box width={WIDE_FIELD_WIDTH}>
            <Select
              id="metric-denominator"
              value={values.denominator || NONE}
              setValue={(v) =>
                form.setValue("denominator", v === NONE ? "" : v)
              }
            >
              <SelectItem value={NONE}>All experiment users</SelectItem>
              {denominatorOptions.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </Select>
          </Box>
        </SetupFieldRow>
      ) : (
        <ValueRow label="Denominator">
          {metric.denominator ? (
            <Link href={`/metric/${metric.denominator}`}>
              {getMetricById(metric.denominator)?.name || "Unknown"}
            </Link>
          ) : (
            "All experiment users"
          )}
        </ValueRow>
      )}
      <MetricWindowRow
        windowSettings={windowSettings}
        edit={
          editing && capSupported
            ? {
                setType: (v) => form.setValue("windowSettings.type", v),
                setUnit: (v) => form.setValue("windowSettings.windowUnit", v),
                valueProps: form.register("windowSettings.windowValue", {
                  valueAsNumber: true,
                }),
              }
            : undefined
        }
      />
    </PageSection>
  );

  const orgPrior = metricDefaults.priorSettings;
  const orgCuped = useOrgCupedText();

  const numberRow = (
    label: string,
    name:
      | "targetMDE"
      | "minSampleSize"
      | "maxPercentChange"
      | "minPercentChange",
    percent: boolean,
  ) => (
    <NumberSettingRow
      label={label}
      name={name}
      percent={percent}
      inputProps={form.register(name, { valueAsNumber: true })}
    />
  );

  const delay = windowSettings.delayValue
    ? `${windowSettings.delayValue} ${windowSettings.delayUnit}`
    : null;
  const cappable =
    capSupported && ["count", "duration", "revenue"].includes(type);
  const capping = cappingText(
    metric.cappingSettings,
    metric.cappingSettings.type === "percentile" &&
      !!metric.cappingSettings.value,
    metric.cappingSettings.type === "absolute" &&
      !!metric.cappingSettings.value,
  );
  const savedPrior = metric.priorSettings?.override
    ? metric.priorSettings
    : {
        proper: !!orgPrior?.proper,
        mean: orgPrior?.mean ?? 0,
        stddev: orgPrior?.stddev ?? DEFAULT_PROPER_PRIOR_STDDEV,
      };

  const analysisRows = editing ? (
    <>
      <MetricGoalRow
        inverse={values.inverse}
        setInverse={(v) => form.setValue("inverse", v)}
      />
      <MetricDelayRow
        unit={windowSettings.delayUnit}
        setUnit={(v) => form.setValue("windowSettings.delayUnit", v)}
        valueProps={form.register("windowSettings.delayValue", {
          valueAsNumber: true,
        })}
      />
      {cappable ? (
        <FactCappingTailEditor
          form={form}
          path="cappingSettings"
          isLower={false}
          metricType={type}
          datasourceType={datasource?.type}
          idSuffix="Upper"
        />
      ) : null}
      {capSupported && !binomial ? (
        <SetupFieldRow
          label="Converted users only"
          content="text"
          changed={changed("ignoreNulls")}
        >
          <Checkbox
            label="Exclude users with a value of zero or less"
            weight="regular"
            value={values.ignoreNulls}
            setValue={(v) => form.setValue("ignoreNulls", v)}
          />
        </SetupFieldRow>
      ) : null}
      {numberRow("Target MDE", "targetMDE", true)}
      <PriorRow
        prior={values.priorSettings}
        setPrior={(p) => form.setValue("priorSettings", p)}
        orgPrior={orgPrior}
      />
      <CupedRow
        override={values.regressionAdjustmentOverride}
        setOverride={(v) => form.setValue("regressionAdjustmentOverride", v)}
        enabled={values.regressionAdjustmentEnabled}
        setEnabled={(v) => form.setValue("regressionAdjustmentEnabled", v)}
        daysProps={form.register("regressionAdjustmentDays", {
          valueAsNumber: true,
        })}
        unavailableReason={cupedUnavailableReason}
      />
    </>
  ) : (
    <>
      <ValueRow label="Metric goal">
        {metric.inverse
          ? "Decrease the metric value"
          : "Increase the metric value"}
      </ValueRow>
      <ValueRow label="Metric delay">
        {delay ? `${delay} after experiment exposure` : <Muted>None</Muted>}
      </ValueRow>
      {cappable ? (
        <ValueRow label="Cap high values">
          {capping ?? <Muted>None</Muted>}
        </ValueRow>
      ) : null}
      {metric.ignoreNulls && (
        <ValueRow label="Converted users only">Yes</ValueRow>
      )}
      <ValueRow label="Target MDE">
        {percentFormatter.format(getTargetMDEForMetric(metric))}
      </ValueRow>
      <ValueRow label="Prior" tooltip={PRIOR_TIP}>
        <OrgDefault
          text={priorSummary(savedPrior)}
          overridden={!!metric.priorSettings?.override}
        />
      </ValueRow>
      <ValueRow label="CUPED">
        {cupedUnavailableReason ? (
          <Muted>{cupedUnavailableReason}</Muted>
        ) : (
          <OrgDefault
            text={
              metric.regressionAdjustmentOverride
                ? cupedText(
                    metric.regressionAdjustmentEnabled,
                    metric.regressionAdjustmentDays,
                  )
                : orgCuped
            }
            overridden={!!metric.regressionAdjustmentOverride}
          />
        )}
      </ValueRow>
    </>
  );

  const displayRows = editing ? (
    <>
      {numberRow("Min metric total", "minSampleSize", false)}
      {numberRow("Max percent change", "maxPercentChange", true)}
      {numberRow("Min percent change", "minPercentChange", true)}
    </>
  ) : (
    <>
      <ValueRow label="Min metric total">
        {binomial
          ? getMinSampleSizeForMetric(metric).toLocaleString()
          : getMetricFormatter(metric.type)(getMinSampleSizeForMetric(metric), {
              currency: displayCurrency,
            })}
      </ValueRow>
      <ValueRow label="Max percent change">
        {percentFormatter.format(getMaxPercentageChangeForMetric(metric))}
      </ValueRow>
      <ValueRow label="Min percent change">
        {percentFormatter.format(getMinPercentageChangeForMetric(metric))}
      </ValueRow>
    </>
  );

  return (
    <>
      {sqlEditorOpen && datasource ? (
        <EditSqlModal
          close={() => setSqlEditorOpen(false)}
          sqlObjectInfo={{ objectType: "Metric", objectName: metric.name }}
          datasourceId={datasource.id}
          requiredColumns={
            new Set([
              "timestamp",
              ...values.userIdTypes,
              ...(binomial ? [] : ["value"]),
            ])
          }
          value={values.sql}
          save={async (v) => form.setValue("sql", v)}
          templateVariables={{
            eventName: values.eventName,
            valueColumn: values.valueColumn,
          }}
        />
      ) : null}
      {confirmSqlReset ? (
        <ConfirmDialog
          title="Reset to default SQL"
          content="This resets the SQL and identifier types to the default template for this data source and type"
          yesText="Reset"
          noText="Cancel"
          onConfirm={() => {
            resetSql(values.type);
            setConfirmSqlReset(false);
          }}
          onCancel={() => setConfirmSqlReset(false)}
        />
      ) : null}
      {typeSection}
      {definition}
      <Box pb="4">
        <Separator size="4" mb="4" />
        <Box {...sectionTransitionProps("advanced")}>
          <AdvancedSection open={advancedOpen} setOpen={setAdvancedOpen}>
            <SettingsCard title="Analysis">{analysisRows}</SettingsCard>
            <SettingsCard title="Display">{displayRows}</SettingsCard>
          </AdvancedSection>
        </Box>
      </Box>
    </>
  );
}
