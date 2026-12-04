import { Fragment, useEffect, useRef } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlus, PiX } from "react-icons/pi";
import { CompoundComponent, CompoundSettings } from "shared/types/fact-table";
import { MAX_COMPOUND_COMPONENTS } from "shared/validators";
import { isProjectListValidForProject } from "shared/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import useFullFactTable from "@/hooks/useFullFactTable";
import { getInitialInlineFilters } from "@/services/metrics";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import { Select, SelectItem } from "@/ui/Select";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { OfficialBadge } from "@/components/Metrics/MetricName";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import {
  CardPart,
  FIELD_WIDTH,
  PartCard,
  PartDivider,
  PartGap,
} from "@/components/FactTables/MetricEditor/cardLayout";

// Components are joined by "and", in any order: the layout says so, so there
// are no step numbers, arrows or drag handles.
export function CompoundAndGap() {
  return (
    <PartGap>
      <PartDivider label="and" iconOnly>
        <Text size="sm" weight="medium" textTransform="uppercase">
          and
        </Text>
      </PartDivider>
    </PartGap>
  );
}

function CompoundComponentInput({
  index,
  component,
  factTableOptions,
  canRemove,
  update,
  remove,
}: {
  index: number;
  component: CompoundComponent;
  factTableOptions: { label: string; value: string }[];
  canRemove: boolean;
  update: (updates: Partial<CompoundComponent>) => void;
  remove: () => void;
}) {
  const { getFactTableById } = useDefinitions();
  const { factTable } = useFullFactTable(component.factTableId || null);
  const changed = useUnsavedChanges();
  const path = `compoundSettings.components.${index}`;

  return (
    <PartCard>
      <CardPart>
        <SetupFieldRow
          label="Fact table"
          labelAlign="center"
          changed={changed(`${path}.factTableId`)}
        >
          <Flex align="center" gap="3">
            <Box width={FIELD_WIDTH}>
              <Select
                aria-label="Fact table"
                value={component.factTableId}
                placeholder="Select a fact table"
                setValue={(factTableId) => {
                  const newFactTable = getFactTableById(factTableId);
                  if (!newFactTable) return;
                  // Filters reference the old table's columns.
                  update({
                    factTableId,
                    rowFilters: getInitialInlineFilters(newFactTable, []),
                  });
                }}
              >
                {factTableOptions.map(({ value: id, label }) => (
                  <SelectItem key={id} value={id}>
                    {label}
                    <OfficialBadge
                      managedBy={getFactTableById(id)?.managedBy}
                      type="fact table"
                      usePortal
                    />
                  </SelectItem>
                ))}
              </Select>
            </Box>
            <Button
              variant="ghost"
              color="gray"
              aria-label="Remove component"
              disabled={!canRemove}
              onClick={remove}
            >
              <PiX />
            </Button>
          </Flex>
        </SetupFieldRow>
        <RowFilterRow
          value={component.rowFilters}
          onChange={(rowFilters) => update({ rowFilters })}
          factTable={factTable}
          canEdit
          changed={changed(`${path}.rowFilters`)}
        />
      </CardPart>
    </PartCard>
  );
}

export default function CompoundComponentsInput({
  value,
  setValue,
  datasource,
  project,
}: {
  value: CompoundSettings;
  setValue: (v: CompoundSettings) => void;
  datasource: string;
  project?: string;
}) {
  const { factTables, getFactTableById } = useDefinitions();

  // Seed inline filter prompts once per component table, like the funnel
  // and numerator editors do.
  const initializedFilterTables = useRef<string[]>([]);
  useEffect(() => {
    let changed = false;
    const components = value.components.map((component, i) => {
      const table = getFactTableById(component.factTableId);
      if (!table || initializedFilterTables.current[i] === table.id) {
        return component;
      }
      initializedFilterTables.current[i] = table.id;
      const rowFilters = getInitialInlineFilters(table, component.rowFilters);
      if (rowFilters.length === component.rowFilters.length) return component;
      changed = true;
      return { ...component, rowFilters };
    });
    if (changed) setValue({ components });
  }, [value, getFactTableById, setValue]);

  const factTableOptions = factTables
    .filter((t) => t.datasource === datasource)
    .filter((t) => isProjectListValidForProject(t.projects, project))
    .map((t) => ({ label: t.name, value: t.id }));

  const update = (index: number, updates: Partial<CompoundComponent>) =>
    setValue({
      components: value.components.map((c, i) =>
        i === index ? { ...c, ...updates } : c,
      ),
    });

  const remove = (index: number) => {
    initializedFilterTables.current.splice(index, 1);
    setValue({ components: value.components.filter((_, i) => i !== index) });
  };

  // A new card starts on the previous card's fact table.
  const add = () => {
    const factTableId = value.components.at(-1)?.factTableId ?? "";
    const factTable = getFactTableById(factTableId);
    setValue({
      components: [
        ...value.components,
        {
          factTableId,
          rowFilters: factTable ? getInitialInlineFilters(factTable) : [],
        },
      ],
    });
  };

  return (
    <>
      {value.components.map((component, i) => (
        <Fragment key={i}>
          {i > 0 && <CompoundAndGap />}
          <CompoundComponentInput
            index={i}
            component={component}
            factTableOptions={factTableOptions}
            canRemove={value.components.length > 2}
            update={(updates) => update(i, updates)}
            remove={() => remove(i)}
          />
        </Fragment>
      ))}
      <Box pb="2">
        <Button
          variant="ghost"
          disabled={value.components.length >= MAX_COMPOUND_COMPONENTS}
          onClick={add}
        >
          <PiPlus /> Add component
        </Button>
      </Box>
    </>
  );
}
