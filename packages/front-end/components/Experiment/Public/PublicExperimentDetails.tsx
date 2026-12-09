import { Flex, Separator } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Metadata from "@/ui/Metadata";
import ScrollArea from "@/ui/ScrollArea";
import { PanelSection, SheetCloseRow } from "@/components/DetailsPanel";
import { useSheetClose } from "@/components/CollapsiblePanelLayout";
import { EmptyValue } from "@/components/DetailsPanelFields";
import {
  ExperimentDates,
  ExperimentStatusField,
} from "@/components/Experiment/TabbedPage/ProjectTagBar";

const count = (n: number, one: string, many: string) =>
  n ? `${n} ${n === 1 ? one : many}` : null;

export default function PublicExperimentDetails({
  experiment,
  linkedFeatureCount,
  visualChangesetCount,
  urlRedirectCount,
}: {
  experiment: ExperimentInterfaceStringDates;
  linkedFeatureCount: number;
  visualChangesetCount: number;
  urlRedirectCount: number;
}) {
  const sheetClose = useSheetClose();
  const linkedChanges = [
    count(linkedFeatureCount, "Feature Flag", "Feature Flags"),
    count(
      visualChangesetCount,
      "AI Visual Editor change",
      "AI Visual Editor changes",
    ),
    count(urlRedirectCount, "URL Redirect", "URL Redirects"),
  ].filter(Boolean);

  return (
    <>
    {sheetClose ? <SheetCloseRow /> : null}
    <ScrollArea fill style={{ flex: 1, minHeight: 0 }}>
      <Flex px="5" py="4" direction="column" gap="4">
        <PanelSection title="General">
          <ExperimentStatusField experiment={experiment} />
          <ExperimentDates experiment={experiment} />
        </PanelSection>
        <Separator size="4" />
        <PanelSection title="Data">
          <Metadata
            size="sm"
            stacked
            label="Experiment key"
            value={experiment.trackingKey || <EmptyValue />}
          />
          <Metadata
            size="sm"
            stacked
            label="Linked changes"
            value={
              linkedChanges.length ? linkedChanges.join(", ") : <EmptyValue />
            }
          />
        </PanelSection>
      </Flex>
    </ScrollArea>
    </>
  );
}
