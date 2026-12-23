import router from "next/router";
import { Box } from "@radix-ui/themes";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";

interface Props {
  close: () => void;
  plan: "Pro" | "Enterprise";
  header?: string;
  isTrial?: boolean;
}

export default function LicenseSuccessModal({
  plan,
  close,
  header,
  isTrial,
}: Props) {
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      cta="Invite Members"
      closeCta="Skip"
      close={close}
      size="md"
      header={header}
      submit={() => {
        router.push("/settings/team?just-subscribed=true");
      }}
    >
      <Box>
        <b>
          {isTrial
            ? `Your free 14-day ${plan} trial has been activated!`
            : `Your ${plan} subscription has been activated!`}
        </b>
      </Box>
      <Box>Invite team members and start exploring {plan} features.</Box>
    </ModalStandard>
  );
}
