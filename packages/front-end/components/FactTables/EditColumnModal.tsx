import { useRef, useState } from "react";
import {
  ColumnInterface,
  FactTableColumnType,
  FactTableInterface,
  JSONColumnFields,
  NumberFormat,
  UpdateColumnProps,
} from "shared/types/fact-table";
import { DEFAULT_MAX_METRIC_SLICE_LEVELS } from "shared/settings";
import { withManagedWarehouseColumnPresets } from "shared/util";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlus, PiX } from "react-icons/pi";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import useSaveFactTableColumn from "@/hooks/useSaveFactTableColumn";
import {
  COLUMN_DATATYPE_OPTIONS,
  getColumnEligibility,
  getColumnRole,
  getSecondaryFilterColumnOptions,
  NUMBER_FORMAT_OPTIONS,
  toConditionalInlineFilters,
} from "@/services/columnEditModel";
import { TextField } from "@/ui/TextField";
import SelectField from "@/components/Forms/SelectField";
import MultiSelectField from "@/ui/MultiSelectField";
import Checkbox from "@/ui/Checkbox";
import HelperText from "@/ui/HelperText";
import { DocLink } from "@/components/DocLink";
import Button from "@/ui/Button";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import SecondaryFiltersField from "./SecondaryFiltersField";

const JSON_FIELD_DATATYPE_OPTIONS = COLUMN_DATATYPE_OPTIONS.filter(
  (o) => o.value !== "json",
);

// Edits one physical column on the redesigned page: the everyday settings up
// top, the rest under Advanced settings.
export default function EditColumnModal({
  factTable,
  column,
  close,
}: {
  factTable: FactTableInterface;
  column: ColumnInterface;
  close: () => void;
}) {
  const saveColumn = useSaveFactTableColumn(factTable);
  const { hasCommercialFeature, settings } = useUser();
  const { getDatasourceById } = useDefinitions();
  const maxLevels =
    settings?.maxMetricSliceLevels ?? DEFAULT_MAX_METRIC_SLICE_LEVELS;

  const [description, setDescription] = useState(column.description || "");
  const [datatype, setDatatype] = useState<FactTableColumnType>(
    column.datatype,
  );
  const [numberFormat, setNumberFormat] = useState<NumberFormat>(
    column.numberFormat || "",
  );
  const [filter, setFilter] = useState(!!column.alwaysInlineFilter);
  const [autoSlice, setAutoSlice] = useState(!!column.isAutoSliceColumn);
  // A preset column that never saved the setting starts with them off
  const [effectiveColumn] = withManagedWarehouseColumnPresets(
    getDatasourceById(factTable.datasource)?.type,
    factTable.id,
    [column],
  );
  const initialTopValuesOn = !effectiveColumn.disableTopValues;
  const [topValuesOn, setTopValuesOn] = useState(initialTopValuesOn);

  const [name, setName] = useState(
    column.name && column.name !== column.column ? column.name : "",
  );
  const [levels, setLevels] = useState(column.autoSlices || []);
  const [lockedLevels, setLockedLevels] = useState(
    column.lockedAutoSlices || [],
  );
  // Level edits made under the saved type, restored when the user switches back
  const originalLevels = useRef({ levels, locked: lockedLevels });
  const [mappings, setMappings] = useState(() =>
    Object.entries(column.conditionalInlineFilters ?? {}).map(
      ([value, column]) => ({ value, column }),
    ),
  );
  const [jsonFields, setJsonFields] = useState<JSONColumnFields>(
    column.jsonFields || {},
  );
  // Open when the column already has advanced values to review
  const [advancedOpen, setAdvancedOpen] = useState(
    (column.datatype === "string" && !!column.autoSlices?.length) ||
      mappings.length > 0 ||
      Object.keys(jsonFields).length > 0,
  );
  const [levelLimitHit, setLevelLimitHit] = useState(false);
  const [newJsonField, setNewJsonField] = useState<{
    key: string;
    datatype: FactTableColumnType;
  }>({ key: "", datatype: "string" });

  // The mapping roles are set in the SQL, so they replace the other settings
  const role = getColumnRole(factTable, column.column);
  const eligibility = getColumnEligibility(factTable, { ...column, datatype });
  const canFilter = eligibility.canFilter;
  const canAutoSlice =
    eligibility.canAutoSlice && hasCommercialFeature("metric-slices");
  // Boolean levels are fixed to true and false
  const showLevels = canAutoSlice && autoSlice && datatype === "string";
  const showMappings = canFilter && filter;
  const canHaveTopValues = eligibility.canHaveTopValues;
  const retyped = !!column.datatype && datatype !== column.datatype;
  const retypeWarning = !retyped
    ? null
    : column.datatype === "json"
      ? "Changing the type breaks Fact Metrics and filters that use this column's JSON fields."
      : column.isAutoSliceColumn
        ? "Changing the type removes this column's Auto Slices from Fact Metrics."
        : null;
  // A new string Auto Slice fills its levels from top values
  const topValuesOff = canHaveTopValues && !topValuesOn;
  const levelsRequired = showLevels && topValuesOff && !levels.length;
  // Open Advanced settings when a change leaves Auto Slice levels to enter
  const openIfLevelsRequired = (
    nextAutoSlice: boolean,
    nextTopValuesOn: boolean,
  ) => {
    if (
      canAutoSlice &&
      nextAutoSlice &&
      datatype === "string" &&
      canHaveTopValues &&
      !nextTopValuesOn &&
      !levels.length
    ) {
      setAdvancedOpen(true);
    }
  };

  const topValues = column.topValues || [];
  const mappingColumnOptions = getSecondaryFilterColumnOptions(
    factTable,
    column.column,
  );
  // Only offered when the column has a setting to tuck away
  const hasAdvanced =
    showLevels ||
    (showMappings && mappingColumnOptions.length > 0) ||
    datatype === "json";

  const addJsonField = () => {
    const key = newJsonField.key.trim();
    if (!key) return;
    setJsonFields({
      ...jsonFields,
      [key]: { datatype: newJsonField.datatype },
    });
    setNewJsonField({ ...newJsonField, key: "" });
  };

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      header="Edit Column"
      subheader={column.column}
      cta="Save"
      ctaEnabled={!levelsRequired}
      ctaDisabledReason="Top values are off, so enter the Auto Slice levels."
      submit={async () => {
        const data: UpdateColumnProps = {
          description,
          name: name.trim() || column.column,
        };
        if (datatype !== column.datatype) data.datatype = datatype;
        if (datatype === "number") data.numberFormat = numberFormat;
        if (datatype === "json") data.jsonFields = jsonFields;
        if (canFilter) {
          data.alwaysInlineFilter = filter;
          if (filter) {
            data.conditionalInlineFilters =
              toConditionalInlineFilters(mappings);
          }
        }
        if (canAutoSlice) data.isAutoSliceColumn = autoSlice;
        // Unchanged, it stays unset so a managed warehouse preset still applies
        if (canHaveTopValues && topValuesOn !== initialTopValuesOn) {
          data.disableTopValues = !topValuesOn;
        }
        if (showLevels) {
          // Left empty on a new Auto Slice, the save loads the top values
          data.autoSlices = levels;
          data.lockedAutoSlices = lockedLevels.filter((l) =>
            levels.includes(l),
          );
        }
        await saveColumn(column, data);
      }}
    >
      <Flex direction="column" gap="4">
        <TextField
          label="Display name"
          placeholder={column.column}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label="Description"
          placeholder="What this column holds"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />

        {/* A role's type must stay one its mapping accepts */}
        {(!role || !column.datatype) && (
          <Box>
            <SelectField
              label="Data type"
              value={datatype}
              onChange={(v) => {
                if (v === datatype) return;
                if (datatype === column.datatype) {
                  originalLevels.current = { levels, locked: lockedLevels };
                }
                const backToOriginal = v === column.datatype;
                setDatatype(v as FactTableColumnType);
                setLevels(backToOriginal ? originalLevels.current.levels : []);
                setLockedLevels(
                  backToOriginal ? originalLevels.current.locked : [],
                );
              }}
              initialOption={column.datatype ? undefined : "Unknown"}
              sort={false}
              options={COLUMN_DATATYPE_OPTIONS}
              containerClassName="mb-0"
            />
            {retypeWarning && (
              <HelperText status="warning" mt="1">
                {retypeWarning}
              </HelperText>
            )}
            {retyped && datatype !== "json" && (
              <HelperText status="info" mt="1">
                Cast the column in the SQL to match, or queries may fail on
                strict warehouses like BigQuery.
              </HelperText>
            )}
          </Box>
        )}

        {role ? (
          <Text as="p" color="text-mid">
            This column is the {role} for this fact table. That mapping is set
            in the SQL.
          </Text>
        ) : datatype === "number" ? (
          <SelectField
            label="Number format"
            value={numberFormat}
            onChange={(v) => setNumberFormat(v as NumberFormat)}
            sort={false}
            options={NUMBER_FORMAT_OPTIONS}
            containerClassName="mb-0"
          />
        ) : null}

        {canFilter && (
          <Checkbox
            label="Filter: always ask for a value when creating metrics"
            weight="medium"
            value={filter}
            setValue={setFilter}
          />
        )}
        {/* Before Auto Slice, which needs top values */}
        {canHaveTopValues && (
          <Checkbox
            label="Top values: load this column's most common values"
            weight="medium"
            description="Turn off for unique IDs and personal data. Turning it off deletes the stored values."
            value={topValuesOn}
            setValue={(value) => {
              setTopValuesOn(value);
              openIfLevelsRequired(autoSlice, value);
            }}
          />
        )}
        {canAutoSlice && (
          <Checkbox
            label="Auto Slice: break experiment results down by this column"
            weight="medium"
            value={autoSlice}
            setValue={(value) => {
              setAutoSlice(value);
              openIfLevelsRequired(value, topValuesOn);
            }}
          />
        )}

        {hasAdvanced && (
          <Box>
            <CollapseTrigger
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              caret="start"
            >
              <Text weight="semibold">Advanced settings</Text>
            </CollapseTrigger>
            <Collapse open={advancedOpen}>
              <Flex direction="column" gap="4" pt="3">
                {showLevels && (
                  <Box>
                    <MultiSelectField
                      label="Auto Slice levels"
                      helpText={
                        <>
                          Up to {maxLevels}.{" "}
                          {topValuesOff
                            ? "Top values are off, so enter the levels."
                            : "Leave empty to use the column's top values."}{" "}
                          <DocLink docSection="autoSlices">Learn more</DocLink>
                        </>
                      }
                      value={levels}
                      options={[...new Set([...topValues, ...levels])].map(
                        (v) => ({ label: v, value: v }),
                      )}
                      creatable
                      placeholder="Select or enter levels..."
                      onChange={(values) => {
                        setLevelLimitHit(values.length > maxLevels);
                        const next = values.slice(0, maxLevels);
                        // Scheduled updates drop levels that aren't top values
                        // unless they're locked
                        if (factTable.autoSliceUpdatesEnabled) {
                          const added = next.filter(
                            (v) =>
                              !levels.includes(v) && !topValues.includes(v),
                          );
                          setLockedLevels([...lockedLevels, ...added]);
                        }
                        setLevels(next);
                      }}
                      containerClassName="mb-0"
                    />
                    {levelLimitHit && (
                      <HelperText status="warning" mt="1">
                        Limit {maxLevels} levels
                      </HelperText>
                    )}
                  </Box>
                )}
                {showLevels && factTable.autoSliceUpdatesEnabled && (
                  <MultiSelectField
                    label="Locked levels"
                    helpText="Kept when scheduled Auto Slice updates run. Unlocking a level that isn't a top value removes it."
                    value={lockedLevels.filter((l) => levels.includes(l))}
                    options={levels.map((v) => ({
                      label: topValues.includes(v)
                        ? v
                        : `${v} (not a top value)`,
                      value: v,
                    }))}
                    onChange={(values) => {
                      // A scheduled update would drop it, so drop it now
                      const unlocked = lockedLevels.filter(
                        (l) => !values.includes(l) && !topValues.includes(l),
                      );
                      setLevels(levels.filter((l) => !unlocked.includes(l)));
                      setLockedLevels(values);
                    }}
                    containerClassName="mb-0"
                  />
                )}

                {showMappings && mappingColumnOptions.length > 0 && (
                  <Box>
                    <Text as="div" weight="semibold">
                      Secondary filters
                    </Text>
                    <Text as="p" size="sm" color="text-mid" mb="2">
                      When certain values are chosen, ask for an additional
                      filter.
                    </Text>
                    <SecondaryFiltersField
                      mappings={mappings}
                      setMappings={setMappings}
                      topValues={topValues}
                      columnOptions={mappingColumnOptions}
                    />
                  </Box>
                )}

                {datatype === "json" && (
                  <Box>
                    <Text as="div" weight="semibold">
                      JSON fields
                    </Text>
                    <Text as="p" size="sm" color="text-mid" mb="2">
                      Detected from recent rows on each refresh. Add fields the
                      detection missed.
                    </Text>
                    <Flex direction="column" gap="2">
                      {Object.entries(jsonFields).map(([key, field]) => (
                        <Flex key={key} gap="2" align="center">
                          <Box flexGrow="1">
                            <Text>{key}</Text>
                          </Box>
                          <Text color="text-mid">{field.datatype}</Text>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Remove ${key}`}
                            onClick={() => {
                              const next = { ...jsonFields };
                              delete next[key];
                              setJsonFields(next);
                            }}
                          >
                            <PiX />
                          </Button>
                        </Flex>
                      ))}
                      <Flex gap="2" align="center">
                        <Box flexGrow="1">
                          <TextField
                            placeholder="Field key"
                            aria-label="New JSON field key"
                            value={newJsonField.key}
                            onChange={(e) =>
                              setNewJsonField({
                                ...newJsonField,
                                key: e.target.value,
                              })
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                addJsonField();
                              }
                            }}
                          />
                        </Box>
                        <SelectField
                          aria-label="New JSON field data type"
                          containerStyle={{ minWidth: 140 }}
                          containerClassName="mb-0"
                          value={newJsonField.datatype}
                          onChange={(v) =>
                            setNewJsonField({
                              ...newJsonField,
                              datatype: v as FactTableColumnType,
                            })
                          }
                          sort={false}
                          options={JSON_FIELD_DATATYPE_OPTIONS}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<PiPlus />}
                          disabled={!newJsonField.key.trim()}
                          onClick={addJsonField}
                        >
                          Add field
                        </Button>
                      </Flex>
                    </Flex>
                  </Box>
                )}
              </Flex>
            </Collapse>
          </Box>
        )}
      </Flex>
    </ModalStandard>
  );
}
