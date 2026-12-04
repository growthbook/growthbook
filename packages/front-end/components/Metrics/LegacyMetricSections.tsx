import { FocusEvent, ReactNode, useState } from "react";
import { UseFormReturn, useFieldArray } from "react-hook-form";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import { PiCheck, PiCopy, PiPlus, PiX } from "react-icons/pi";
import { MetricInterface, MetricType, Operator } from "shared/types/metric";
import { MetricWindowSettings } from "shared/types/fact-table";
import {
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_REGRESSION_ADJUSTMENT_DAYS,
} from "shared/constants";
import { isBinomialMetric } from "shared/experiments";
import Link from "@/ui/Link";
import Tooltip from "@/ui/Tooltip";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { CopyIcon, FullscreenIcon } from "@/ui/ActionIcons";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import HelperText from "@/ui/HelperText";
import TextField from "@/ui/TextField";
import MultiSelectField from "@/ui/MultiSelectField";
import SegmentedControl from "@/ui/SegmentedControl";
import { Select, SelectItem } from "@/ui/Select";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import { getMetricFormatter } from "@/services/metrics";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useCurrency } from "@/hooks/useCurrency";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import InlineCode from "@/components/SyntaxHighlighting/InlineCode";
import AdvancedSection from "@/components/AdvancedSection";
import CornerActions from "@/components/Features/CornerActions";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { SettingsCard } from "@/components/Experiment/TabbedPage/AnalysisPlanAdvanced";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import {
  FIELD_WIDTH,
  HALF_WIDTH,
  Muted,
  PageSection,
  sectionTransitionProps,
  TIME_UNITS,
  TimeUnit,
  WIDE_FIELD_WIDTH,
} from "@/components/FactTables/MetricEditor/cardLayout";
import {
  MetricSettingsFormValues,
  usesEventName,
  usesValueColumn,
} from "@/components/Metrics/MetricForm";
import { FactCappingTailEditor } from "@/components/Metrics/MetricForm/MetricCappingSettingsForm";
import styles from "./LegacyMetricSections.module.scss";

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 2,
});

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const METRIC_TYPES: MetricType[] = ["binomial", "count", "duration", "revenue"];

const OPERATORS: { value: Operator; label: string }[] = [
  { value: "=", label: "equals" },
  { value: "!=", label: "does not equal" },
  { value: "~", label: "matches the regex" },
  { value: "!~", label: "does not match the regex" },
  { value: "<", label: "is less than" },
  { value: ">", label: "is greater than" },
  { value: "<=", label: "is less than or equal to" },
  { value: ">=", label: "is greater than or equal to" },
];

// A select option can't have an empty value.
const NONE = "none";

const WINDOW_LABELS = {
  conversion: "Conversion window",
  lookback: "Lookback window",
};

// What an edit can change, as the save bar lists it.
export const LEGACY_METRIC_CHANGES: { label: string; paths: string[] }[] = [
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

// A setting read back as text, as the fact metric page reads its own.
function ValueRow({
  label,
  tooltip,
  children,
}: {
  label: string;
  tooltip?: string;
  children: ReactNode;
}) {
  return (
    <SetupFieldRow label={label} tooltip={tooltip} content="text">
      <Box minWidth="0">{children}</Box>
    </SetupFieldRow>
  );
}

function OrgDefault({
  text,
  overridden,
}: {
  text: string;
  overridden: boolean;
}) {
  return (
    <Text>
      {text}
      {overridden ? null : <Muted> · Organization default</Muted>}
    </Text>
  );
}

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
}: {
  label: string;
  language: "sql" | "javascript";
  value: string;
  setValue: (value: string) => void;
  editing: boolean;
  minLines?: number;
  placeholder?: string;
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
              <Tooltip content={copySuccess ? "Copied" : "Copy to clipboard"}>
                <IconButton
                  type="button"
                  radius="full"
                  variant="ghost"
                  aria-label="Copy to clipboard"
                  onClick={() => {
                    if (!copySuccess) performCopy(value);
                  }}
                >
                  <CopyIcon copied={copySuccess} size="sm" />
                </IconButton>
              </Tooltip>
              <Tooltip content="View in full screen">
                <IconButton
                  type="button"
                  radius="full"
                  variant="ghost"
                  aria-label="View in full screen"
                  onClick={() => setFullscreen(true)}
                >
                  <FullscreenIcon size="sm" />
                </IconButton>
              </Tooltip>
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
        onRequestFullscreen={() => setFullscreen(true)}
      />
      {modal}
    </>
  );
}

const priorSummary = (p: { proper: boolean; mean: number; stddev: number }) =>
  p.proper
    ? `Proper prior · Mean ${p.mean} · Standard deviation ${p.stddev}`
    : "Improper prior";

const cupedText = (on: boolean | undefined, days: number | undefined) =>
  on
    ? `On · ${days ?? DEFAULT_REGRESSION_ADJUSTMENT_DAYS} day lookback`
    : "Off";

// A legacy metric's definition and advanced settings, read as text or, while
// editing, as the fact metric page's own controls.
export default function LegacyMetricSections({
  metric,
  form,
  editing,
}: {
  metric: MetricInterface;
  form: UseFormReturn<MetricSettingsFormValues>;
  editing: boolean;
}) {
  const { getDatasourceById, getMetricById, metrics } = useDefinitions();
  const { hasCommercialFeature } = useUser();
  const settings = useOrgSettings();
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
  const hasCuped = hasCommercialFeature("regression-adjustment");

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

  const setType = (t: MetricType) => {
    form.setValue("type", t);
    if (t === "count") {
      form.setValue("valueColumn", "1");
    } else if (values.valueColumn === "1") {
      // 1 only counts rows, so it doesn't carry over to other types.
      form.setValue("valueColumn", "");
    }
    if (t === "binomial") form.setValue("ignoreNulls", false);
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
        />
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
                  aria-label="Column"
                  placeholder="Column"
                  {...form.register(`conditions.${i}.column`)}
                />
              </Box>
              <Box flexGrow="1" minWidth="0">
                <Select
                  aria-label="Operator"
                  value={values.conditions[i]?.operator ?? "="}
                  setValue={(v) =>
                    form.setValue(`conditions.${i}.operator`, v as Operator)
                  }
                >
                  {OPERATORS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                  {supportsJS && (
                    <SelectItem value="=>">custom javascript</SelectItem>
                  )}
                </Select>
              </Box>
              <Box flexGrow="1" minWidth="0">
                <TextField
                  aria-label="Value"
                  placeholder="Value"
                  {...form.register(`conditions.${i}.value`)}
                />
              </Box>
              <IconButton
                type="button"
                variant="ghost"
                color="gray"
                aria-label="Remove condition"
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
  const windowType = windowSettings.type;

  const definition = (
    <PageSection name="definition" title="Definition">
      {editing ? (
        <SetupFieldRow
          label="Type"
          content="field"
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
        <ValueRow label="Type">{capitalize(metric.type)}</ValueRow>
      )}
      <ValueRow label="Data Source">
        {datasource ? (
          <Link href={`/datasources/${datasource.id}`}>{datasource.name}</Link>
        ) : (
          <Muted>None</Muted>
        )}
      </ValueRow>
      {datasource?.type === "google_analytics" &&
        (editing ? (
          textField("GA metric", "table")
        ) : (
          <ValueRow label="GA metric">{metric.table}</ValueRow>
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
            setValue={(v) => form.setValue("queryFormat", v)}
            options={[
              { value: "sql", label: "SQL" },
              { value: "builder", label: "Query Builder" },
            ]}
          />
        </SetupFieldRow>
      ) : null}
      {datasource?.properties?.hasSettings &&
        (sqlMode && (editing || sql) ? sqlRows : builderRows)}
      {editing ? (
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
              <SelectItem value={NONE}>All Experiment Users</SelectItem>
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
            "All Experiment Users"
          )}
        </ValueRow>
      )}
      {editing && capSupported ? (
        <SetupFieldRow
          label="Metric window"
          htmlFor="metric-window"
          content="field"
          changed={changed(
            "windowSettings.type",
            "windowSettings.windowValue",
            "windowSettings.windowUnit",
          )}
        >
          <Flex direction="column" gap="2" align="start">
            <Box width={WIDE_FIELD_WIDTH}>
              <Select
                id="metric-window"
                value={windowType || NONE}
                setValue={(v) =>
                  form.setValue(
                    "windowSettings.type",
                    v === NONE ? "" : (v as "conversion" | "lookback"),
                  )
                }
              >
                <SelectItem value={NONE}>None</SelectItem>
                <SelectItem value="conversion">
                  {WINDOW_LABELS.conversion}
                </SelectItem>
                <SelectItem value="lookback">
                  {WINDOW_LABELS.lookback}
                </SelectItem>
              </Select>
            </Box>
            {windowType ? (
              <Flex align="center" gap="3" wrap="wrap">
                <Text>
                  {windowType === "conversion" ? "Within" : "Only the last"}
                </Text>
                <Box width={HALF_WIDTH}>
                  <TextField
                    aria-label="Window length"
                    type="number"
                    min={1}
                    step={1}
                    required
                    {...form.register("windowSettings.windowValue", {
                      valueAsNumber: true,
                    })}
                  />
                </Box>
                <Box width={HALF_WIDTH}>
                  <Select
                    aria-label="Window unit"
                    value={windowSettings.windowUnit}
                    setValue={(v) =>
                      form.setValue(
                        "windowSettings.windowUnit",
                        v as MetricWindowSettings["windowUnit"],
                      )
                    }
                  >
                    {TIME_UNITS.map((unit) => (
                      <SelectItem key={unit} value={unit}>
                        {unit}
                      </SelectItem>
                    ))}
                  </Select>
                </Box>
                <Text>
                  {windowType === "conversion"
                    ? windowSettings.delayValue
                      ? "of exposure + metric delay"
                      : "of first exposure"
                    : "of the experiment"}
                </Text>
              </Flex>
            ) : null}
          </Flex>
        </SetupFieldRow>
      ) : (
        <ValueRow label="Metric window">
          {windowType ? (
            <Text>
              {WINDOW_LABELS[windowType]}
              <Muted>
                {" "}
                · {windowSettings.windowValue} {windowSettings.windowUnit}
              </Muted>
            </Text>
          ) : (
            <Muted>None</Muted>
          )}
        </ValueRow>
      )}
    </PageSection>
  );

  // Prior and CUPED, as the fact metric page edits them.
  const prior = values.priorSettings;
  const orgPrior = metricDefaults.priorSettings;
  const priorNumberField = (
    name: "priorSettings.mean" | "priorSettings.stddev",
  ) => {
    const field = form.register(name, {
      setValueAs: (v: unknown) => {
        const n = String(v).trim() === "" ? NaN : Number(v);
        return Number.isFinite(n) ? n : form.getValues(name);
      },
    });
    return {
      ...field,
      onBlur: async (e: FocusEvent<HTMLInputElement>) => {
        await field.onBlur(e);
        form.setValue(name, form.getValues(name));
      },
    };
  };
  const orgCuped = cupedText(
    settings.regressionAdjustmentEnabled,
    settings.regressionAdjustmentDays,
  );

  const numberRow = (
    label: string,
    name:
      | "targetMDE"
      | "minSampleSize"
      | "maxPercentChange"
      | "minPercentChange",
    percent: boolean,
  ) => (
    <SetupFieldRow
      label={label}
      content="field"
      htmlFor={`metric-${name}`}
      changed={changed(name)}
    >
      <Box width={FIELD_WIDTH}>
        <TextField
          id={`metric-${name}`}
          type="number"
          step="any"
          append={percent ? "%" : undefined}
          {...form.register(name, { valueAsNumber: true })}
        />
      </Box>
    </SetupFieldRow>
  );

  const delay = windowSettings.delayValue
    ? `${windowSettings.delayValue} ${windowSettings.delayUnit}`
    : null;
  const cappable =
    capSupported && ["count", "duration", "revenue"].includes(type);
  const capping =
    metric.cappingSettings.type && metric.cappingSettings.value
      ? metric.cappingSettings.type === "percentile"
        ? `Percentile ${metric.cappingSettings.value}${
            metric.cappingSettings.ignoreZeros ? " · Ignoring zeros" : ""
          }`
        : `Absolute ${metric.cappingSettings.value}`
      : null;
  const savedPrior = metric.priorSettings?.override
    ? metric.priorSettings
    : {
        proper: !!orgPrior?.proper,
        mean: orgPrior?.mean ?? 0,
        stddev: orgPrior?.stddev ?? DEFAULT_PROPER_PRIOR_STDDEV,
      };

  const analysisRows = editing ? (
    <>
      <SetupFieldRow
        label="Metric goal"
        content="field"
        htmlFor="metric-goal"
        changed={changed("inverse")}
      >
        <Box width={WIDE_FIELD_WIDTH}>
          <Select
            id="metric-goal"
            value={values.inverse ? "1" : "0"}
            setValue={(v) => form.setValue("inverse", v === "1")}
          >
            <SelectItem value="0">Increase the metric value</SelectItem>
            <SelectItem value="1">Decrease the metric value</SelectItem>
          </Select>
        </Box>
      </SetupFieldRow>
      {capSupported ? (
        <SetupFieldRow
          label="Metric delay"
          content="field"
          htmlFor="metric-delay"
          changed={changed(
            "windowSettings.delayValue",
            "windowSettings.delayUnit",
          )}
        >
          <Flex align="center" gap="3" wrap="wrap">
            <Box width={HALF_WIDTH}>
              <TextField
                id="metric-delay"
                type="number"
                placeholder="0"
                {...form.register("windowSettings.delayValue", {
                  valueAsNumber: true,
                })}
              />
            </Box>
            <Box width={HALF_WIDTH}>
              <Select
                aria-label="Delay unit"
                value={windowSettings.delayUnit}
                setValue={(v) =>
                  form.setValue("windowSettings.delayUnit", v as TimeUnit)
                }
              >
                {TIME_UNITS.map((unit) => (
                  <SelectItem key={unit} value={unit}>
                    {unit}
                  </SelectItem>
                ))}
              </Select>
            </Box>
            <Text>after experiment exposure</Text>
          </Flex>
        </SetupFieldRow>
      ) : null}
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
      <SetupFieldRow
        label="Prior"
        tooltip="Only applies to Bayesian analyses"
        content="text"
        changed={changed("priorSettings")}
      >
        <Flex direction="column" gap="2" align="start">
          <Checkbox
            label="Override organization default"
            weight="regular"
            description={
              prior.override || !orgPrior
                ? undefined
                : `Organization default: ${priorSummary(orgPrior)}`
            }
            value={prior.override}
            setValue={(override) =>
              form.setValue("priorSettings", { ...prior, override })
            }
          />
          {prior.override ? (
            <Flex direction="column" gap="2" pl="5">
              <Checkbox
                label="Use a proper prior"
                weight="regular"
                value={prior.proper}
                setValue={(proper) =>
                  form.setValue("priorSettings", { ...prior, proper })
                }
              />
              {prior.proper ? (
                <>
                  <Flex align="center" gap="3" wrap="wrap">
                    <Text>Mean</Text>
                    <Box width={HALF_WIDTH}>
                      <TextField
                        aria-label="Prior mean"
                        type="number"
                        step="any"
                        {...priorNumberField("priorSettings.mean")}
                      />
                    </Box>
                    <Text>Standard deviation</Text>
                    <Box width={HALF_WIDTH}>
                      <TextField
                        aria-label="Prior standard deviation"
                        type="number"
                        step="any"
                        {...priorNumberField("priorSettings.stddev")}
                      />
                    </Box>
                  </Flex>
                  {prior.stddev > 0 ? (
                    <Text size="sm" color="text-mid">
                      The average lift is {percentFormatter.format(prior.mean)},
                      with ~68% of lifts between{" "}
                      {percentFormatter.format(prior.mean - prior.stddev)} and{" "}
                      {percentFormatter.format(prior.mean + prior.stddev)}
                    </Text>
                  ) : (
                    <HelperText status="error" size="sm">
                      Standard deviation must be above 0
                    </HelperText>
                  )}
                </>
              ) : null}
            </Flex>
          ) : null}
        </Flex>
      </SetupFieldRow>
      <SetupFieldRow
        label="CUPED"
        content="text"
        changed={changed(
          "regressionAdjustmentOverride",
          "regressionAdjustmentEnabled",
          "regressionAdjustmentDays",
        )}
      >
        {cupedUnavailableReason ? (
          <Muted>{cupedUnavailableReason}</Muted>
        ) : (
          <Flex direction="column" gap="2" align="start">
            <Checkbox
              label={
                <PremiumTooltip commercialFeature="regression-adjustment">
                  Override organization default
                </PremiumTooltip>
              }
              weight="regular"
              description={
                values.regressionAdjustmentOverride
                  ? undefined
                  : `Organization default: ${orgCuped}`
              }
              value={values.regressionAdjustmentOverride}
              setValue={(v) => form.setValue("regressionAdjustmentOverride", v)}
              disabled={!hasCuped}
            />
            {values.regressionAdjustmentOverride ? (
              <Flex direction="column" gap="2" pl="5">
                <Checkbox
                  label="Apply CUPED to this metric"
                  weight="regular"
                  value={!!values.regressionAdjustmentEnabled}
                  setValue={(v) =>
                    form.setValue("regressionAdjustmentEnabled", v)
                  }
                  disabled={!hasCuped}
                />
                <Flex align="center" gap="3">
                  <Text>Pre-exposure lookback</Text>
                  <Box width={HALF_WIDTH}>
                    <TextField
                      aria-label="Pre-exposure lookback"
                      type="number"
                      min="0"
                      append="days"
                      disabled={!hasCuped}
                      {...form.register("regressionAdjustmentDays", {
                        valueAsNumber: true,
                      })}
                    />
                  </Box>
                </Flex>
              </Flex>
            ) : null}
          </Flex>
        )}
      </SetupFieldRow>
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
      <ValueRow label="Prior" tooltip="Only applies to Bayesian analyses">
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
