import { Fragment } from "react";
import { FunnelSettings } from "shared/types/fact-table";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import FactTableLink from "@/components/FactTables/MetricEditor/FactTableLink";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import { PartCard } from "@/components/FactTables/MetricEditor/cardLayout";
import {
  conversionWindowText,
  FunnelStepGap,
  FunnelStepTitle,
} from "@/components/FactTables/MetricEditor/funnelStepParts";

export default function FunnelStepsDisplay({
  funnelSettings,
}: {
  funnelSettings: FunnelSettings;
}) {
  const { getFactTableById } = useDefinitions();

  return (
    <>
      {funnelSettings.steps.map((step, i) => {
        const window = conversionWindowText(step, i);
        return (
          <Fragment key={i}>
            {i > 0 && <FunnelStepGap />}
            <PartCard
              label={i === 0 ? "Steps" : null}
              title={
                <FunnelStepTitle
                  index={i}
                  name={
                    <Text weight="semibold" color="text-high">
                      {step.name || `Step ${i + 1}`}
                    </Text>
                  }
                />
              }
            >
              <SetupFieldRow label="Fact table" content="text">
                <FactTableLink id={step.factTableId} />
              </SetupFieldRow>
              <RowFilterRow
                value={step.rowFilters || []}
                onChange={() => {}}
                factTable={getFactTableById(step.factTableId) ?? null}
                canEdit={false}
              />
              {window ? (
                <SetupFieldRow label="Conversion window" content="text">
                  <Text>{window}</Text>
                </SetupFieldRow>
              ) : null}
              {step.optional ? (
                <SetupFieldRow label="Optional" content="text">
                  <Text>Users can skip this step</Text>
                </SetupFieldRow>
              ) : null}
            </PartCard>
          </Fragment>
        );
      })}
    </>
  );
}
