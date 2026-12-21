import {
  SavedGroupInterface,
  SavedGroupWithoutValues,
} from "shared/types/saved-group";
import { isEmpty } from "lodash";
import { Flex, Text } from "@radix-ui/themes";
import {
  totalSavedGroupReferences,
  useSavedGroupReferences,
} from "@/hooks/useSavedGroupReferences";
import Callout from "@/ui/Callout";
import LoadingSpinner from "@/components/LoadingSpinner";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import OverflowText from "@/components/Experiment/TabbedPage/OverflowText";
import SavedGroupReferencesList from "./SavedGroupReferencesList";

interface SavedGroupDeleteModalProps {
  savedGroup: SavedGroupInterface | SavedGroupWithoutValues;
  close: () => void;
  onDelete: () => Promise<void>;
}

export default function SavedGroupDeleteModal({
  savedGroup,
  close,
  onDelete,
}: SavedGroupDeleteModalProps) {
  const { references, loading } = useSavedGroupReferences(savedGroup.id);

  const referencingFeatures = references?.features ?? [];
  const referencingExperiments = references?.experiments ?? [];
  const referencingBandits = references?.contextualBandits ?? [];
  const referencingInterleavings = references?.interleavings ?? [];
  const referencingSavedGroups = references?.savedGroups ?? [];

  const hasReferences =
    !isEmpty(referencingFeatures) ||
    !isEmpty(referencingExperiments) ||
    !isEmpty(referencingBandits) ||
    !isEmpty(referencingInterleavings) ||
    !isEmpty(referencingSavedGroups);

  const canDelete = !loading && !hasReferences;

  return (
    <ModalStandard
      trackingEventModalType=""
      header={
        <OverflowText maxWidth={400}>
          Delete <em>{savedGroup.groupName}</em>
        </OverflowText>
      }
      close={close}
      open={true}
      cta="Delete"
      ctaColor="red"
      submit={onDelete}
      ctaEnabled={canDelete}
    >
      {loading ? (
        <Text color="gray">
          <LoadingSpinner /> Checking Saved Group references...
        </Text>
      ) : hasReferences ? (
        <Flex direction="column" gap="4">
          <Callout status="error">
            <Text as="p" weight="bold" mb="2">
              Cannot delete Saved Group
            </Text>
            <Text as="p" mb="0">
              Before you can delete this group, you will need to remove any
              references to it. Check the following item
              {totalSavedGroupReferences(references) > 1 && "s"} below:
            </Text>
          </Callout>
          <SavedGroupReferencesList
            features={referencingFeatures}
            experiments={referencingExperiments}
            contextualBandits={referencingBandits}
            interleavings={referencingInterleavings}
            savedGroups={referencingSavedGroups}
          />
        </Flex>
      ) : (
        <Text as="p" mb="0">
          Are you sure? This action cannot be undone.
        </Text>
      )}
    </ModalStandard>
  );
}
