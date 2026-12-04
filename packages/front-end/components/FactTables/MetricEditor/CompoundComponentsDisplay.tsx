import { Fragment } from "react";
import { CompoundSettings } from "shared/types/fact-table";
import { useDefinitions } from "@/services/DefinitionsContext";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { CompoundAndGap } from "@/components/FactTables/CompoundComponentsInput";
import FactTableLink from "@/components/FactTables/MetricEditor/FactTableLink";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import {
  CardPart,
  PartCard,
} from "@/components/FactTables/MetricEditor/cardLayout";

export default function CompoundComponentsDisplay({
  compoundSettings,
}: {
  compoundSettings: CompoundSettings;
}) {
  const { getFactTableById } = useDefinitions();

  return (
    <>
      {compoundSettings.components.map((component, i) => (
        <Fragment key={i}>
          {i > 0 && <CompoundAndGap />}
          <PartCard>
            <CardPart>
              <SetupFieldRow label="Fact table" content="text">
                <FactTableLink id={component.factTableId} />
              </SetupFieldRow>
              <RowFilterRow
                value={component.rowFilters}
                onChange={() => {}}
                factTable={getFactTableById(component.factTableId) ?? null}
                canEdit={false}
              />
            </CardPart>
          </PartCard>
        </Fragment>
      ))}
    </>
  );
}
