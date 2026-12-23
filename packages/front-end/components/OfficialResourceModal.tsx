import Text from "@/ui/Text";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";

type ResourceType =
  | "Segment"
  | "Fact Table"
  | "Fact Metric"
  | "Fact Filter"
  | "Metric";

export default function OfficialResourceModal({
  close,
  resourceType,
  onSubmit,
  source,
}: {
  close: () => void;
  resourceType: ResourceType;
  onSubmit: () => Promise<void>;
  source: string;
}) {
  return (
    <ModalStandard
      open={true}
      trackingEventModalType={`convert-to-official-${resourceType}`}
      trackingEventModalSource={source}
      close={close}
      header={`Convert to Official ${resourceType}?`}
      submit={onSubmit}
      cta="Convert"
    >
      <Text as="p" mb="0">
        Once it&apos;s official, only admins and people with the Manage Official
        Resources policy can change it in the app
      </Text>
    </ModalStandard>
  );
}
