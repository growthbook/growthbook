import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import GrowthBookLogo from "@/components/Layout/GrowthBookLogo";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";

// Stands in for the whole app, so its one action is the only way out.
export default function BlockingModal({
  title,
  cta,
  submit,
  children,
}: {
  title: string;
  cta: string;
  submit: () => Promise<void>;
  children: ReactNode;
}) {
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={() => {}}
      closeCta={null}
      fillOnPhone="center"
      header={
        <Flex direction="column" gap="5">
          <GrowthBookLogo showWordmark />
          {title}
        </Flex>
      }
      cta={cta}
      submit={submit}
    >
      {children}
    </ModalStandard>
  );
}
